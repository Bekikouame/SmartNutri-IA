import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import type { AllergyDto, CreateAllergyDto, UpdateAllergyDto } from './dto/allergy.dto.js';
import { UserAllergy } from './entities/user-allergy.entity.js';

/** Violation d'unicite. Ici : deux fois le meme allergene pour un compte. */
const SQLSTATE_UNIQUE_VIOLATION = '23505';

/**
 * Allergies et intolerances declarees par l'utilisateur.
 *
 * ROLE DE CETTE CLASSE
 * Gerer la collection des allergies de l'utilisateur authentifie. C'est la
 * seule ressource de l'etape 5 qui soit une collection : il y a un profil et
 * des reglages, mais autant d'allergies que l'utilisateur en declare.
 *
 * ## DONNEE DE SANTE : deux regles non negociables
 *
 * **1. Un identifiant inconnu ET un identifiant appartenant a autrui donnent
 * le MEME 404.** Jamais 403. Repondre « interdit » confirmerait que la ligne
 * existe : en essayant des identifiants, un tiers apprendrait combien
 * d'allergies un autre compte a declarees. Le §9 interdit a un utilisateur de
 * consulter les donnees d'un autre ; en deduire leur existence est deja une
 * fuite.
 *
 * Techniquement, cela ne demande aucune vigilance particuliere : la clause
 * `WHERE` porte **toujours** sur `(id, user_id)`. Une ligne appartenant a
 * autrui n'est donc pas trouvee - il n'y a pas de verification de propriete a
 * oublier.
 *
 * **2. Pas de doublon deguise par la casse.** L'index unique
 * `(user_id, lower(allergy_name))` l'empeche en base. « Arachide » et
 * « arachide » declarees toutes deux, dont une seule serait corrigee plus
 * tard, affaibliraient les alertes de l'etape 10.
 *
 * ## Ce que cette classe ne fait PAS
 *
 * Elle n'interprete rien. Elle ne deduit pas qu'un repas est sans danger, ne
 * rapproche aucun nom d'allergene d'un aliment du catalogue, et ne hierarchise
 * pas les gravites. Le §9 est explicite : « Une simple detection visuelle ne
 * suffit jamais a confirmer l'absence d'allergenes. » Ces lignes servent a
 * **alerter** aux etapes 8 et 10 ; elles ne certifient jamais une absence.
 */
@Injectable()
export class AllergiesService {
  constructor(
    @InjectRepository(UserAllergy)
    private readonly allergies: Repository<UserAllergy>,
  ) {}

  /**
   * Liste les allergies de l'utilisateur.
   *
   * @param userId identifiant issu du jeton verifie
   * @returns les allergies, les plus graves d'abord
   *
   * Le tri est fait par la base sur l'ordre du type enum `allergy_severity`,
   * qui va de `mild` a `anaphylactic` : l'ordre de declaration d'un type enum
   * PostgreSQL **est** son ordre de tri. `DESC` place donc l'anaphylaxie en
   * tete. Trier cote serveur par une liste ecrite a la main dupliquerait cette
   * information, et les deux finiraient par diverger.
   */
  public async list(userId: string): Promise<AllergyDto[]> {
    const lignes = await this.allergies.find({
      where: { userId },
      order: { severity: 'DESC', allergyName: 'ASC' },
      // La reference est chargee pour que la reponse dise si la declaration a
      // ete reconnue. Une jointure, et non une requete par ligne.
      relations: { allergen: true },
    });

    return lignes.map((ligne) => this.versDto(ligne));
  }

  /**
   * Lit une allergie precise.
   *
   * @param userId identifiant issu du jeton verifie
   * @param id identifiant de l'allergie
   * @throws {NotFoundException} inconnue, ou appartenant a un autre compte
   */
  public async read(userId: string, id: string): Promise<AllergyDto> {
    return this.versDto(await this.lireOuEchouer(userId, id));
  }

  /**
   * Declare une allergie.
   *
   * @param userId identifiant issu du jeton verifie
   * @param dto nom et gravite ; la gravite est obligatoire
   * @returns l'allergie creee
   * @throws {ConflictException} cet allergene est deja declare, casse ignoree
   */
  public async create(userId: string, dto: CreateAllergyDto): Promise<AllergyDto> {
    let resultat;

    try {
      resultat = await this.allergies.insert({
        userId,
        allergyName: dto.allergyName,
        severity: dto.severity,
        notes: dto.notes ?? null,
        // Correction des allergenes : le texte libre est relie a la reference
        // quand il y correspond. C'est ce lien qui permet l'alerte par la
        // COMPOSITION des fiches, et non plus seulement par leur nom.
        allergenId: await this.resoudreAllergene(dto.allergyName),
      });
    } catch (erreur: unknown) {
      // Le `try` n'entoure QUE l'insertion. Y inclure la relecture ferait
      // passer un 404 de relecture par le traducteur de conflits, qui n'a rien
      // a voir avec lui.
      this.leverConflitOuPropager(erreur, dto.allergyName);
    }

    const id = resultat.identifiers[0]?.['id'] as string | undefined;

    if (id === undefined) {
      throw new Error("L'insertion de l'allergie n'a renvoye aucun identifiant.");
    }

    return this.read(userId, id);
  }

  /**
   * Modifie une allergie.
   *
   * @param userId identifiant issu du jeton verifie
   * @param id identifiant de l'allergie
   * @param dto champs a changer ; `notes: null` efface la note
   * @returns l'allergie apres modification
   * @throws {NotFoundException} inconnue, ou appartenant a un autre compte
   * @throws {ConflictException} le nouveau nom est deja declare
   *
   * L'existence est verifiee AVANT la modification, pour distinguer deux
   * situations que le client doit pouvoir distinguer : « cette allergie n'est
   * pas a vous » (404) et « vous en avez deja une de ce nom » (409).
   */
  public async update(userId: string, id: string, dto: UpdateAllergyDto): Promise<AllergyDto> {
    await this.lireOuEchouer(userId, id);

    const aModifier = {
      // Quand le nom change, le lien vers la reference est RECALCULE : passer
      // de « lait » a « fraise » doit retirer le lien, sinon l'alerte par
      // composition continuerait a se declencher sur le lait.
      ...(dto.allergyName !== undefined && {
        allergyName: dto.allergyName,
        allergenId: await this.resoudreAllergene(dto.allergyName),
      }),
      ...(dto.severity !== undefined && { severity: dto.severity }),
      // `notes` est le seul champ annulable : `null` efface, `undefined`
      // conserve. Les deux doivent donc etre distingues explicitement.
      ...(dto.notes !== undefined && { notes: dto.notes }),
    };

    if (Object.keys(aModifier).length > 0) {
      try {
        // La clause porte sur les deux colonnes, comme partout ailleurs : meme
        // apres la lecture ci-dessus, l'ecriture ne fait pas confiance a l'id
        // seul.
        await this.allergies.update({ id, userId }, aModifier);
      } catch (erreur: unknown) {
        this.leverConflitOuPropager(erreur, dto.allergyName ?? '');
      }
    }

    return this.read(userId, id);
  }

  /**
   * Supprime une allergie.
   *
   * @param userId identifiant issu du jeton verifie
   * @param id identifiant de l'allergie
   * @throws {NotFoundException} inconnue, ou appartenant a un autre compte
   *
   * Suppression reelle, et non un indicateur « retiree ». Une allergie que
   * l'utilisateur declare ne plus avoir ne doit plus declencher d'alerte, et
   * garder la ligne ferait porter cette responsabilite a chaque lecture - une
   * seule omission suffirait a alerter a tort, ou a ne plus alerter du tout.
   */
  public async remove(userId: string, id: string): Promise<void> {
    const resultat = await this.allergies.delete({ id, userId });

    if ((resultat.affected ?? 0) === 0) {
      throw new NotFoundException("Cette allergie n'existe pas.");
    }
  }

  /**
   * Lit une ligne appartenant a l'utilisateur, ou leve un 404.
   *
   * La clause `WHERE` porte sur `(id, user_id)`. Une ligne appartenant a un
   * autre compte n'est donc **pas trouvee**, et produit exactement le meme 404
   * qu'un identifiant inexistant - sans qu'aucune comparaison de proprietaire
   * n'ait a etre ecrite, ni donc oubliee.
   */
  private async lireOuEchouer(userId: string, id: string): Promise<UserAllergy> {
    const ligne = await this.allergies.findOne({
      where: { id, userId },
      relations: { allergen: true },
    });

    if (ligne === null) {
      throw new NotFoundException("Cette allergie n'existe pas.");
    }

    return ligne;
  }

  /**
   * Leve un 409 si l'erreur est une violation d'unicite, sinon propage.
   *
   * @throws {ConflictException} l'allergene est deja declare
   * @throws {unknown} toute autre erreur, inchangee
   *
   * Le type de retour est `never` : cette methode ne rend jamais la main. Elle
   * leve elle-meme au lieu de renvoyer une erreur a lever, pour que l'appelant
   * n'ait pas a se demander s'il doit faire quelque chose du resultat.
   *
   * Le nom de l'allergene EST repris dans le message, contrairement a
   * l'adresse e-mail a l'inscription. La difference est reelle : ce nom vient
   * du client lui-meme et concerne son propre compte, donc le lui renvoyer ne
   * lui apprend rien. Une adresse e-mail, elle, confirmerait l'existence du
   * compte d'un tiers.
   */
  private leverConflitOuPropager(erreur: unknown, nom: string): never {
    const details = (erreur as { driverError?: { code?: string } }).driverError;

    if (details?.code === SQLSTATE_UNIQUE_VIOLATION) {
      throw new ConflictException(`L'allergie « ${nom} » est deja declaree sur ce compte.`);
    }

    throw erreur;
  }

  /**
   * Relie un texte libre a un allergene de reference, s'il y correspond.
   *
   * @param texte ce que l'utilisateur a ecrit
   * @returns l'identifiant de l'allergene, ou `null` si rien ne correspond
   *
   * ## LA COMPARAISON EST EXACTE, ET SURTOUT PAS APPROCHANTE
   *
   * Sur le texte replie - minuscules, sans accent -, contre le code et contre
   * les synonymes. Un rapprochement approchant ferait resoudre « laitue » vers
   * « lait », et declencherait une alerte au lait sur une salade. Une alerte
   * fausse apprend a l'utilisateur a les ignorer, ce qui est pire que pas
   * d'alerte du tout.
   *
   * ## UN `null` N'EST PAS UN ECHEC
   *
   * « Fraise », « kiwi », « sarrasin » ne figurent pas parmi les 14 allergenes
   * reglementaires, et doivent rester declarables. L'alerte se fera alors par
   * rapprochement sur le NOM de l'aliment, et la reponse de l'API le signale
   * par `origin: "name"` - une information indicative, pas une certitude.
   */
  private async resoudreAllergene(texte: string): Promise<string | null> {
    const lignes = await this.allergies.manager.query<{ id: string }[]>(
      `SELECT a.id
         FROM allergens a
        WHERE lower(sans_accent($1)) = a.code
           OR lower(sans_accent($1)) = ANY(
                SELECT lower(sans_accent(s)) FROM unnest(a.synonyms) AS s
              )
        LIMIT 1`,
      [texte],
    );

    return lignes[0]?.id ?? null;
  }

  private versDto(ligne: UserAllergy): AllergyDto {
    return {
      id: ligne.id,
      allergyName: ligne.allergyName,
      severity: ligne.severity,
      notes: ligne.notes,
      // Dit au client si sa declaration a ete RECONNUE. Un `null` n'est pas
      // une erreur, mais il change la fiabilite des alertes a venir : l'ecran
      // de declaration peut proposer la liste de reference pour y remedier.
      allergenCode: ligne.allergen?.code ?? null,
      createdAt: ligne.createdAt,
      updatedAt: ligne.updatedAt,
    };
  }
}
