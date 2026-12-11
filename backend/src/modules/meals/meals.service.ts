import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { EntityManager } from 'typeorm';
import { Repository } from 'typeorm';

import type { NumericString } from '../../database/numeric.js';
import { StorageService } from '../storage/storage.service.js';
import {
  type CreateMealDto,
  DATE_REPAS_MIN,
  type MealDto,
  type MealPageDto,
  type NutritionTotalsDto,
  TOLERANCE_JOURS_FUTUR,
  type UpdateMealDto,
} from './dto/meal.dto.js';
import type { StatutDemandable } from './dto/meal-status.dto.js';
import { PAGE_TAILLE_DEFAUT, type SearchMealsDto } from './dto/search-meals.dto.js';
import { Meal } from './entities/meal.entity.js';
import { DailySummariesService } from '../tracking/daily-summaries.service.js';
import { MealStatus, type MealType } from './meals.enums.js';

/**
 * Les statuts dans lesquels un repas accepte encore des modifications.
 *
 * Une fois `confirmed`, le contenu du repas est comptabilise dans les resumes
 * quotidiens (etape 11) : le modifier sans recalculer ces resumes les rendrait
 * faux en silence. Une fois `discarded`, il n'y a plus rien a modifier.
 *
 * `analyzing` n'en fait pas partie : pendant qu'une analyse tourne (etape 8),
 * changer le contenu produirait un resultat portant sur un repas qui n'existe
 * plus sous cette forme.
 */
const STATUTS_MODIFIABLES: readonly MealStatus[] = [
  MealStatus.Draft,
  MealStatus.PendingConfirmation,
];

/** Une ligne de repas telle que la requete de lecture la renvoie. */
interface LigneRepas {
  readonly id: string;
  readonly meal_type: MealType;
  readonly meal_date: string;
  readonly description: string | null;
  readonly status: MealStatus;
  readonly item_count: string;
  readonly image_count: string;
  readonly calories: NumericString;
  readonly proteins: NumericString;
  readonly carbohydrates: NumericString;
  readonly fats: NumericString;
  readonly fiber: NumericString | null;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly total_rows?: string;
}

/**
 * Repas de l'utilisateur : creation, historique, cycle de vie.
 *
 * ## LE CLOISONNEMENT N'EST PAS UN CONTROLE, C'EST UNE FORME DE REQUETE
 *
 * Le §9 impose : « Ne laisse jamais un utilisateur consulter les donnees d'un
 * autre utilisateur. » Toutes les requetes de ce service portent
 * `user_id = $userId` **dans leur clause WHERE**, et l'identifiant vient du
 * jeton verifie.
 *
 * La difference avec un controle d'acces explicite est importante : il n'y a
 * aucun endroit ou l'on lit d'abord la ligne, puis ou l'on compare son
 * proprietaire. Un repas d'autrui ne remonte simplement jamais, et la reponse
 * est 404 - pas 403. Un 403 confirmerait au demandeur que l'identifiant existe,
 * ce qui est deja une information qu'il ne doit pas obtenir.
 *
 * ## LES TOTAUX SONT CALCULES PAR POSTGRESQL, JAMAIS EN TYPESCRIPT
 *
 * Decision D-012. Les cinq cumuls viennent d'un `sum()` dans une jointure
 * laterale, et sont castes en `numeric(12,2)` pour que le JSON porte toujours
 * `"0.00"` plutot que tantot `"0"` tantot `"0.00"`.
 *
 * Ce n'est pas du zele : ce total alimente les resumes quotidiens de l'etape
 * 11. Une derive de flottant introduite ici se propagerait a toutes les
 * statistiques de l'application.
 */
@Injectable()
export class MealsService {
  private readonly logger = new Logger(MealsService.name);

  constructor(
    @InjectRepository(Meal)
    private readonly meals: Repository<Meal>,
    // Etape 11 : le resume d'une journee doit suivre les repas confirmes
    // (§5.19). La dependance ne va que dans ce sens - le module de suivi lit
    // `meals` en SQL et ne connait pas celui-ci.
    private readonly resumes: DailySummariesService,
    private readonly stockage: StorageService,
  ) {}

  /**
   * Cree un repas vide.
   *
   * @param userId proprietaire, issu du jeton
   * @param dto type, date et description facultative
   * @returns le repas cree, au statut `draft`
   * @throws {BadRequestException} si la date n'existe pas ou sort des bornes
   *
   * Le repas nait VIDE : les aliments et les photos s'ajoutent ensuite. C'est
   * impose par le flux central du cahier des charges, ou les aliments viennent
   * de l'analyse de la photo et n'existent donc pas a la creation.
   */
  public async create(userId: string, dto: CreateMealDto): Promise<MealDto> {
    this.verifierDateDeRepas(dto.mealDate);

    const cree = this.meals.create({
      userId,
      mealType: dto.mealType,
      mealDate: dto.mealDate,
      description: dto.description ?? null,
      status: MealStatus.Draft,
    });

    const enregistre = await this.meals.save(cree);

    // Relecture par la requete commune plutot que construction a la main : le
    // repas vient d'etre cree, donc ses compteurs valent zero et ses totaux
    // « 0.00 » - mais les ecrire ici en dur les ferait diverger du jour ou la
    // requete changerait.
    return this.read(userId, enregistre.id);
  }

  /**
   * Historique des repas, filtre et pagine.
   *
   * @param userId proprietaire, issu du jeton
   * @param dto bornes de dates, type, statut, pagination ; tous facultatifs
   * @returns une page de repas, du plus recent au plus ancien
   * @throws {BadRequestException} si `from` est posterieur a `to`
   */
  public async search(userId: string, dto: SearchMealsDto): Promise<MealPageDto> {
    if (dto.from !== undefined && dto.to !== undefined && dto.from > dto.to) {
      // Comparaison de chaines volontaire : le format AAAA-MM-JJ est
      // lexicographiquement ordonne, donc elle est exacte, et elle ne construit
      // aucune Date - donc aucun fuseau ne s'en mele.
      throw new BadRequestException(
        `L'intervalle demande est vide : « from » (${dto.from}) est posterieur a ` +
          `« to » (${dto.to}).`,
      );
    }

    const limit = dto.limit ?? PAGE_TAILLE_DEFAUT;
    const offset = dto.offset ?? 0;

    const conditions = ['m.user_id = $1'];
    const parametres: unknown[] = [userId];

    const ajouter = (condition: string, valeur: unknown): void => {
      parametres.push(valeur);
      conditions.push(condition.replace('$n', `$${String(parametres.length)}`));
    };

    if (dto.from !== undefined) {
      ajouter('m.meal_date >= $n::date', dto.from);
    }
    if (dto.to !== undefined) {
      ajouter('m.meal_date <= $n::date', dto.to);
    }
    if (dto.mealType !== undefined) {
      ajouter('m.meal_type = $n', dto.mealType);
    }
    if (dto.status !== undefined) {
      ajouter('m.status = $n', dto.status);
    }

    parametres.push(limit, offset);
    const indexLimit = parametres.length - 1;
    const indexOffset = parametres.length;

    const lignes = await this.meals.manager.query<LigneRepas[]>(
      `${this.selectionCommune()}
        WHERE ${conditions.join(' AND ')}
        ORDER BY m.meal_date DESC, m.created_at DESC, m.id DESC
        LIMIT $${String(indexLimit)} OFFSET $${String(indexOffset)}`,
      parametres,
    );

    return {
      items: lignes.map((ligne) => this.versDto(ligne)),
      // `count(*) OVER ()` compte les lignes APRES le filtre et AVANT la
      // limite : c'est exactement le total, obtenu sans seconde requete. Quand
      // aucune ligne ne correspond, il n'y a pas de ligne pour le porter, et le
      // total vaut bien zero.
      total: Number(lignes[0]?.total_rows ?? 0),
      limit,
      offset,
    };
  }

  /**
   * Lit un repas, sans son contenu detaille.
   *
   * @param userId proprietaire, issu du jeton
   * @param mealId identifiant du repas
   * @returns le repas, avec ses compteurs et ses totaux
   * @throws {NotFoundException} si le repas n'existe pas OU appartient a autrui
   */
  public async read(userId: string, mealId: string): Promise<MealDto> {
    return this.versDto(await this.lireLigneOuEchouer(userId, mealId));
  }

  /**
   * Modifie le type, la date ou la description d'un repas.
   *
   * @param userId proprietaire, issu du jeton
   * @param mealId identifiant du repas
   * @param dto champs a changer ; les absents sont conserves
   * @returns le repas modifie
   * @throws {NotFoundException} si le repas n'existe pas ou appartient a autrui
   * @throws {ConflictException} si le repas n'est plus modifiable
   * @throws {BadRequestException} si la nouvelle date est invalide
   */
  public async update(userId: string, mealId: string, dto: UpdateMealDto): Promise<MealDto> {
    const ligne = await this.lireLigneOuEchouer(userId, mealId);
    this.exigerModifiable(ligne);

    if (dto.mealDate !== undefined) {
      this.verifierDateDeRepas(dto.mealDate);
    }

    const champs: Partial<Meal> = {};
    if (dto.mealType !== undefined) {
      champs.mealType = dto.mealType;
    }
    if (dto.mealDate !== undefined) {
      champs.mealDate = dto.mealDate;
    }
    if (dto.description !== undefined) {
      // Chaine vide = effacement explicite. Sans cette traduction, la colonne
      // porterait une chaine vide, qui ne se distingue pas de « vide » a
      // l'affichage mais s'en distingue dans toute requete `IS NULL`.
      champs.description = dto.description === '' ? null : dto.description;
    }

    if (Object.keys(champs).length === 0) {
      // Rien a changer : on ne touche pas a `updated_at`. Un PATCH vide qui
      // modifierait l'horodatage ferait croire a une modification.
      return this.versDto(ligne);
    }

    await this.meals.update({ id: mealId, userId }, champs);
    return this.read(userId, mealId);
  }

  /**
   * Confirme ou ecarte un repas.
   *
   * @param userId proprietaire, issu du jeton
   * @param mealId identifiant du repas
   * @param statut `confirmed` ou `discarded`, les seuls actes de l'utilisateur
   * @returns le repas dans son nouveau statut
   * @throws {NotFoundException} si le repas n'existe pas ou appartient a autrui
   * @throws {ConflictException} si le repas est deja fige
   *
   * ## LA TRANSITION EST CONDITIONNELLE EN BASE, PAS SEULEMENT VERIFIEE
   *
   * L'`UPDATE` porte `status IN ('draft','pending_confirmation')` dans son
   * `WHERE`, et le nombre de lignes affectees est teste. Verifier le statut par
   * une lecture prealable puis ecrire laisserait une fenetre entre les deux :
   * deux confirmations simultanees passeraient toutes les deux le controle.
   * Ici, la seconde affecte zero ligne et recoit un 409.
   *
   * C'est la meme technique que la rotation des jetons de l'etape 4.
   */
  public async changeStatus(
    userId: string,
    mealId: string,
    statut: StatutDemandable,
  ): Promise<MealDto> {
    // Verifie d'abord l'existence et l'appartenance, pour distinguer un 404
    // d'un 409 : sans cela, un repas d'autrui et un repas deja confirme
    // rendraient la meme reponse.
    await this.lireLigneOuEchouer(userId, mealId);

    const resultat = await this.meals
      .createQueryBuilder()
      .update(Meal)
      .set({ status: statut })
      .where('id = :mealId AND user_id = :userId AND status IN (:...modifiables)', {
        mealId,
        userId,
        modifiables: STATUTS_MODIFIABLES,
      })
      .execute();

    if ((resultat.affected ?? 0) === 0) {
      throw new ConflictException(
        'Ce repas est deja fige : son statut ne peut plus changer. Seuls les repas en ' +
          'brouillon ou en attente de confirmation acceptent un changement de statut.',
      );
    }

    const repas = await this.read(userId, mealId);

    // ETAPE 11 : seule la CONFIRMATION fait entrer un repas dans le resume de
    // sa journee. Un repas ecarte n'y etait pas, donc son abandon ne change
    // rien - recalculer pour rien ferait avancer `updated_at` sans raison, et
    // laisserait croire a un changement.
    if (statut === MealStatus.Confirmed) {
      await this.resumes.recalculerJoursSansEchouer(userId, [repas.mealDate]);
    }

    return repas;
  }

  /**
   * Change le statut d'un repas depuis l'interieur du backend (etape 8).
   *
   * @param mealId repas vise
   * @param nouveau statut a poser
   * @param statutsAttendus statuts depuis lesquels la transition est permise
   * @param manager transaction en cours, si l'appelant en tient une
   * @returns true si la transition a eu lieu, false si le repas n'etait pas
   *   dans l'un des statuts attendus
   *
   * ## POURQUOI CETTE METHODE EXISTE A COTE DE `changeStatus`
   *
   * `changeStatus` sert le CLIENT, et ses regles lui sont propres : elle
   * n'accepte que `confirmed` et `discarded` (type `StatutDemandable`), refuse
   * tout repas deja fige, et verifie l'appartenance pour distinguer 404 et 409.
   *
   * Le flux d'analyse a besoin de transitions que le client ne doit jamais
   * pouvoir demander - `analyzing`, `pending_confirmation` - et qui ne portent
   * pas de verification d'appartenance, parce que l'appelant l'a deja faite.
   * Elargir `changeStatus` pour servir les deux usages reviendrait a ouvrir au
   * client l'ecriture de `analyzing` : il pourrait faire croire a une analyse
   * en cours qu'aucun traitement ne menerait jamais a terme. C'est exactement
   * ce que l'etape 7 a ferme, et cela doit rester ferme.
   *
   * ## POURQUOI LA TRANSITION EST CONDITIONNELLE, ET NON UNE SIMPLE ECRITURE
   *
   * `statutsAttendus` est obligatoire. Le `WHERE` porte sur le statut courant,
   * donc deux requetes concurrentes ne peuvent pas toutes deux croire avoir
   * fait la transition : la seconde affecte zero ligne et recoit `false`. Une
   * ecriture inconditionnelle ecraserait un statut pose entre-temps - par
   * exemple ramener a `pending_confirmation` un repas que l'utilisateur vient
   * de confirmer.
   *
   * Le `false` n'est pas traduit en exception ici : seul l'appelant sait si un
   * statut inattendu est un conflit a signaler ou une situation a ignorer.
   */
  public async appliquerStatutInterne(
    mealId: string,
    nouveau: MealStatus,
    statutsAttendus: readonly MealStatus[],
    manager?: EntityManager,
  ): Promise<boolean> {
    const depot = manager === undefined ? this.meals : manager.getRepository(Meal);

    const resultat = await depot
      .createQueryBuilder()
      .update(Meal)
      .set({ status: nouveau })
      .where('id = :mealId AND status IN (:...attendus)', { mealId, attendus: statutsAttendus })
      .execute();

    return (resultat.affected ?? 0) > 0;
  }

  /**
   * Supprime reellement un repas, ses aliments et ses photos.
   *
   * @param userId proprietaire, issu du jeton
   * @param mealId identifiant du repas
   * @throws {NotFoundException} si le repas n'existe pas ou appartient a autrui
   *
   * ## POURQUOI UNE SUPPRESSION REELLE, ALORS QUE `discarded` EXISTE
   *
   * Les deux repondent a des besoins differents, et confondre les deux serait
   * une perte d'information :
   *
   *  - `discarded` signifie « ce repas a existe, je ne veux pas le compter ».
   *    La trace reste, et l'etape 8 en a besoin : l'historique des analyses
   *    renvoie au repas analyse.
   *  - la suppression signifie « ce repas n'aurait jamais du etre saisi ».
   *
   * Le choix est coherent avec D-014, qui a retenu la suppression reelle pour
   * l'effacement d'un compte.
   *
   * ## L'ORDRE DES DEUX SYSTEMES EST LE POINT DELICAT
   *
   * `ON DELETE CASCADE` efface `meal_items` et `meal_images` **en base**, et
   * ne sait rien du stockage d'objets. Les cles sont donc relevees AVANT la
   * suppression : apres, plus rien ne permettrait de les retrouver, et chaque
   * photo resterait dans le seau pour toujours.
   *
   * Les objets sont supprimes APRES la base, et un echec de suppression
   * d'objet ne fait PAS echouer l'operation : la ligne est deja partie, et
   * renvoyer une erreur laisserait croire au client que le repas existe encore.
   * Un objet orphelin est journalise, inoffensif, et recuperable par un
   * balayage ulterieur.
   */
  public async remove(userId: string, mealId: string): Promise<void> {
    const ligne = await this.lireLigneOuEchouer(userId, mealId);

    const cles = await this.meals.manager.query<{ storage_key: string }[]>(
      `SELECT storage_key FROM meal_images WHERE meal_id = $1`,
      [mealId],
    );

    await this.meals.delete({ id: mealId, userId });

    const echecs = await this.stockage.supprimerPlusieurs(cles.map((ligne) => ligne.storage_key));

    if (echecs.length > 0) {
      this.logger.warn(
        `Repas ${mealId} supprime, mais ${String(echecs.length)} objet(s) sur ` +
          `${String(cles.length)} n'ont pas pu etre retires du seau. Ils sont orphelins.`,
      );
    }

    // ETAPE 11 : la suppression est le seul chemin par lequel un repas
    // CONFIRME peut quitter une journee. Sa modification, elle, est refusee
    // des qu'il est fige (`STATUTS_MODIFIABLES`), et ses aliments avec elle :
    // c'est pourquoi ce module n'a que DEUX points de recalcul, et non un par
    // ecriture.
    await this.resumes.recalculerJoursSansEchouer(userId, [ligne.meal_date]);
  }

  /**
   * Verifie qu'un repas existe et appartient a cet utilisateur.
   *
   * @param userId proprietaire, issu du jeton
   * @param mealId identifiant du repas
   * @throws {NotFoundException} si le repas n'existe pas ou appartient a autrui
   *
   * POURQUOI CETTE METHODE EST PUBLIQUE
   *
   * `MealItemsService` et `MealImagesService` en ont besoin : ajouter un
   * aliment ou une photo a un repas d'autrui doit etre impossible. La regle est
   * ecrite ICI, une seule fois, plutot que recopiee dans chaque service - une
   * copie oubliee serait exactement le trou que le §9 interdit.
   */
  public async exigerRepasAccessible(userId: string, mealId: string): Promise<void> {
    await this.lireLigneOuEchouer(userId, mealId);
  }

  /**
   * Verifie qu'un repas existe, appartient a cet utilisateur, ET est modifiable.
   *
   * @param userId proprietaire, issu du jeton
   * @param mealId identifiant du repas
   * @throws {NotFoundException} si le repas n'existe pas ou appartient a autrui
   * @throws {ConflictException} si le repas est fige
   *
   * L'ordre des deux echecs compte : l'appartenance est verifiee AVANT l'etat.
   * Sinon, un repas confirme appartenant a autrui renverrait 409, ce qui
   * confirmerait son existence a un tiers.
   */
  public async exigerRepasModifiable(userId: string, mealId: string): Promise<void> {
    this.exigerModifiable(await this.lireLigneOuEchouer(userId, mealId));
  }

  /**
   * Lit la ligne d'un repas appartenant a cet utilisateur, ou echoue.
   *
   * @param userId proprietaire attendu
   * @param mealId identifiant du repas
   * @returns la ligne brute
   * @throws {NotFoundException} si aucune ligne ne correspond au COUPLE
   *
   * Le filtre porte sur `(id, user_id)` et non sur le seul identifiant : un
   * repas d'autrui donne donc 404, exactement comme un identifiant inexistant.
   */
  private async lireLigneOuEchouer(userId: string, mealId: string): Promise<LigneRepas> {
    const lignes = await this.meals.manager.query<LigneRepas[]>(
      `${this.selectionCommune()} WHERE m.user_id = $1 AND m.id = $2`,
      [userId, mealId],
    );

    const ligne = lignes[0];
    if (ligne === undefined) {
      throw new NotFoundException(`Aucun repas ${mealId} sur ce compte.`);
    }
    return ligne;
  }

  /**
   * Refuse l'operation si le repas est fige.
   *
   * @param ligne repas deja lu
   * @throws {ConflictException} si le statut n'autorise plus la modification
   *
   * 409 et non 403 : il ne s'agit pas d'un droit manquant mais d'un etat
   * incompatible. Le meme utilisateur, sur le meme repas, aurait reussi avant
   * de le confirmer.
   */
  private exigerModifiable(ligne: LigneRepas): void {
    if (!STATUTS_MODIFIABLES.includes(ligne.status)) {
      throw new ConflictException(
        `Ce repas est au statut « ${ligne.status} » : il n'est plus modifiable. Son contenu ` +
          'alimente les resumes quotidiens, et le modifier les rendrait faux.',
      );
    }
  }

  /**
   * Verifie qu'une date de repas est reelle et vraisemblable.
   *
   * @param date chaine deja validee au format AAAA-MM-JJ par le DTO
   * @throws {BadRequestException} si la date n'existe pas ou sort des bornes
   *
   * ## TROIS CONTROLES, ET POURQUOI LE DEUXIEME EXISTE
   *
   * 1. la date doit etre analysable - `new Date('2026-02-30')` ne leve pas ;
   * 2. elle doit se **renormaliser a l'identique**. C'est le controle que l'on
   *    oublie : JavaScript accepte `2026-02-30` et le ramene au 2 mars. Sans
   *    cette comparaison, l'utilisateur enregistrerait un repas a une date
   *    qu'il n'a pas saisie ;
   * 3. elle doit tenir entre `DATE_REPAS_MIN` et demain - voir
   *    `TOLERANCE_JOURS_FUTUR` pour la raison de « demain » et non
   *    « aujourd'hui ».
   */
  private verifierDateDeRepas(date: string): void {
    const analysee = new Date(`${date}T00:00:00Z`);

    if (Number.isNaN(analysee.getTime())) {
      throw new BadRequestException(`La date « ${date} » n'existe pas.`);
    }

    if (analysee.toISOString().slice(0, 10) !== date) {
      throw new BadRequestException(
        `La date « ${date} » n'existe pas : elle a ete ramenee au ` +
          `${analysee.toISOString().slice(0, 10)}.`,
      );
    }

    if (date < DATE_REPAS_MIN) {
      throw new BadRequestException(`La date « ${date} » est anterieure au ${DATE_REPAS_MIN}.`);
    }

    const limite = new Date(Date.now() + TOLERANCE_JOURS_FUTUR * 86_400_000)
      .toISOString()
      .slice(0, 10);

    if (date > limite) {
      throw new BadRequestException(
        `La date « ${date} » est dans le futur. Un repas est un releve de ce qui a ete ` +
          `mange ; la limite acceptee est ${limite}.`,
      );
    }
  }

  /**
   * Requete de lecture commune a la liste et a la lecture unitaire.
   *
   * @returns le `SELECT ... FROM`, sans clause `WHERE`
   *
   * ## POURQUOI DU SQL ECRIT A LA MAIN
   *
   * Deux choses que le constructeur de requetes de TypeORM n'exprime pas :
   *
   *  - la **jointure laterale** qui cumule les cinq valeurs nutritionnelles en
   *    un seul passage. Ecrites en sous-requetes correlees, il en faudrait
   *    sept ; ecrites en jointure simple avec `GROUP BY`, les repas sans
   *    aliment disparaitraient - le defaut exact evite au catalogue a l'etape 6
   *    pour les categories vides ;
   *  - `count(*) OVER ()`, qui donne le total de la page sans seconde requete.
   *
   * Une seule definition, utilisee aux deux endroits : la liste et la fiche ne
   * peuvent donc pas diverger sur la facon de calculer un total.
   */
  private selectionCommune(): string {
    return `
      SELECT m.id,
             m.meal_type,
             m.meal_date::text AS meal_date,
             m.description,
             m.status,
             m.created_at,
             m.updated_at,
             a.item_count,
             a.calories,
             a.proteins,
             a.carbohydrates,
             a.fats,
             a.fiber,
             i.image_count,
             count(*) OVER () AS total_rows
        FROM meals m
        LEFT JOIN LATERAL (
               SELECT count(*)                                    AS item_count,
                      coalesce(sum(mi.calories),      0)::numeric(12,2) AS calories,
                      coalesce(sum(mi.proteins),      0)::numeric(12,2) AS proteins,
                      coalesce(sum(mi.carbohydrates), 0)::numeric(12,2) AS carbohydrates,
                      coalesce(sum(mi.fats),          0)::numeric(12,2) AS fats,
                      -- LA FIBRE N'EST PAS SOMMEE COMME LES AUTRES.
                      --
                      -- « sum() » ignore les NULL : un repas melangeant une
                      -- fibre connue et une inconnue aurait affiche la somme
                      -- des connues, presentee comme un total. Une
                      -- sous-estimation silencieuse, et le client n'aurait eu
                      -- aucun moyen de la detecter.
                      --
                      -- Des qu'UN SEUL aliment a une fibre inconnue, le total
                      -- vaut NULL : « non renseignee ». Meme discipline que
                      -- l'estimation de calories de l'etape 9, qui vaut NULL
                      -- quand aucun poids n'est connu - on ne complete jamais
                      -- une valeur manquante par zero.
                      CASE
                        WHEN count(*) FILTER (WHERE mi.fiber IS NULL) > 0 THEN NULL
                        ELSE coalesce(sum(mi.fiber), 0)::numeric(12,2)
                      END                                        AS fiber
                 FROM meal_items mi
                WHERE mi.meal_id = m.id
             ) a ON true
        LEFT JOIN LATERAL (
               SELECT count(*) AS image_count
                 FROM meal_images img
                WHERE img.meal_id = m.id
             ) i ON true`;
  }

  /**
   * Traduit une ligne de base en DTO.
   *
   * @param ligne ligne telle que `selectionCommune` la renvoie
   * @returns le DTO de reponse
   *
   * Les cinq cumuls restent des CHAINES : ils viennent de colonnes `numeric` et
   * la regle D-012 interdit de les faire passer par le `number` de JavaScript.
   * Les compteurs, eux, sont de vrais entiers : `count()` renvoie un `bigint`,
   * que le pilote rend en chaine, et `Number` est exact pour un nombre
   * d'aliments ou de photos.
   */
  private versDto(ligne: LigneRepas): MealDto {
    const totals: NutritionTotalsDto = {
      calories: ligne.calories,
      proteins: ligne.proteins,
      carbohydrates: ligne.carbohydrates,
      fats: ligne.fats,
      fiber: ligne.fiber,
    };

    return {
      id: ligne.id,
      mealType: ligne.meal_type,
      mealDate: ligne.meal_date,
      description: ligne.description,
      status: ligne.status,
      editable: STATUTS_MODIFIABLES.includes(ligne.status),
      itemCount: Number(ligne.item_count),
      imageCount: Number(ligne.image_count),
      totals,
      createdAt: ligne.created_at.toISOString(),
      updatedAt: ligne.updated_at.toISOString(),
    };
  }
}
