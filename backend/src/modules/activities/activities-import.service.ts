import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { Intensity } from './activities.enums.js';
import { Activity } from './entities/activity.entity.js';

/** Une activite a importer. */
export interface ActiviteAImporter {
  readonly name: string;
  readonly category: string;
  readonly intensity: Intensity;
  readonly description?: string | null;
  /**
   * Coefficient MET propre a l'activite, facultatif.
   *
   * Absent ou `null`, l'activite recevra le representant de sa bande
   * d'intensite. Le champ n'existe que pour accueillir un fichier derive d'une
   * source verifiable - le Compendium of Physical Activities - et l'import ne
   * fabrique jamais de valeur.
   */
  readonly met?: number | null;
}

/** Contenu attendu du fichier d'import. */
export interface CatalogueActivitesAImporter {
  readonly activities: readonly ActiviteAImporter[];
}

/** Ce que l'import a fait, pour le journal et pour les tests. */
export interface ResultatImportActivites {
  readonly creees: number;
  readonly misesAJour: number;
}

/**
 * Import du catalogue d'activites.
 *
 * ## POURQUOI L'ECRITURE NE PASSE PAS PAR L'API
 *
 * Meme raison qu'au catalogue alimentaire (D-017) : la table n'appartient a
 * personne, et le projet n'a pas de systeme de role. Mais le risque est ici
 * plus direct : `intensity` est l'ENTREE DU CALCUL DE CALORIES. Faire passer
 * « Yoga » de `low` a `high` multiplierait par 2,8 les estimations de toutes
 * les seances de yoga de tous les utilisateurs. Une route ouverte a tout compte
 * authentifie serait donc un levier sur les statistiques des autres.
 *
 * ## CE SERVICE N'EMBARQUE AUCUNE DONNEE
 *
 * Il lit un fichier fourni. `activites-exemple.json` existe pour montrer le
 * format et faire tourner les tests ; il n'est pas un referentiel.
 *
 * ## IDEMPOTENCE
 *
 * La cle est `lower(name)` : relancer l'import avec le meme fichier ne cree
 * aucun doublon et met simplement les champs a jour. Un referentiel
 * d'activites se corrige - une intensite mal classee doit pouvoir etre
 * rectifiee sans supprimer l'activite, ce qui serait de toute facon refuse par
 * le `ON DELETE RESTRICT` des seances existantes.
 */
@Injectable()
export class ActivitiesImportService {
  private readonly logger = new Logger(ActivitiesImportService.name);

  constructor(
    @InjectRepository(Activity)
    private readonly activities: Repository<Activity>,
  ) {}

  /**
   * Importe un catalogue d'activites.
   *
   * @param catalogue les activites a importer
   * @returns le detail de ce qui a ete cree ou mis a jour
   * @throws {Error} une intensite ne fait pas partie des trois bandes connues
   *
   * ## TOUT OU RIEN
   *
   * L'ensemble est fait dans UNE transaction, comme l'import alimentaire : un
   * fichier a moitie importe laisserait un catalogue dont on ne saurait pas
   * ou l'import s'est arrete.
   */
  public async importer(catalogue: CatalogueActivitesAImporter): Promise<ResultatImportActivites> {
    const intensitesConnues = new Set<string>(Object.values(Intensity));

    for (const activite of catalogue.activities) {
      // Les memes bornes que le CHECK `ck_activities_met` : le repos complet
      // vaut 1 par definition, et les efforts mesures les plus intenses
      // plafonnent vers 23. Verifie ici pour nommer l'activite fautive, la
      // base restant la derniere barriere.
      if (activite.met !== undefined && activite.met !== null) {
        if (!Number.isFinite(activite.met) || activite.met < 1 || activite.met > 25) {
          throw new Error(
            `L'activite « ${activite.name} » porte le MET ${String(activite.met)}, ` +
              `hors des bornes 1 a 25 du Compendium of Physical Activities.`,
          );
        }
      }

      if (!intensitesConnues.has(activite.intensity)) {
        // Verification AVANT la transaction : une intensite inconnue ferait
        // echouer la conversion vers le type enum de PostgreSQL par une erreur
        // 22P02 illisible. Mieux vaut nommer l'activite et les valeurs
        // acceptees.
        throw new Error(
          `L'activite « ${activite.name} » porte l'intensite « ${String(activite.intensity)} », ` +
            `qui n'existe pas. Valeurs acceptees : ${Object.values(Intensity).join(', ')}.`,
        );
      }
    }

    return this.activities.manager.transaction(async (manager) => {
      let creees = 0;
      let misesAJour = 0;

      for (const activite of catalogue.activities) {
        // La cible du conflit est la contrainte d'unicite `activities_name_unique`,
        // qui porte sur `name` tel quel. L'unicite est donc SENSIBLE A LA CASSE :
        // « Marche » et « marche » seraient deux activites distinctes. C'est une
        // limite du schema de l'etape 3, pas de cet import ; la corriger
        // demanderait un index sur expression, donc une migration.
        const resultat = await manager.query<{ cree: boolean }[]>(
          `INSERT INTO activities (name, description, category, intensity, met)
                VALUES ($1, $2, $3, $4::intensity, $5::numeric)
           ON CONFLICT (name) DO UPDATE SET
                description = EXCLUDED.description,
                category    = EXCLUDED.category,
                intensity   = EXCLUDED.intensity,
                met         = EXCLUDED.met
             RETURNING (xmax = 0) AS cree`,
          [
            activite.name,
            activite.description ?? null,
            activite.category,
            activite.intensity,
            // `?? null` et non `?? valeurDeBande` : un fichier sans MET REMET
            // la colonne a NULL, donc au repli. C'est voulu - l'import est la
            // source de verite du catalogue, et une valeur retiree du fichier
            // doit disparaitre de la base, sinon on ne pourrait jamais
            // corriger un MET faux qu'en en ecrivant un autre.
            activite.met ?? null,
          ],
        );

        // `xmax = 0` distingue insertion et mise a jour : PostgreSQL laisse
        // `xmax` a zero sur une ligne nouvellement inseree. Meme technique
        // qu'a l'import alimentaire.
        if (resultat[0]?.cree === true) {
          creees += 1;
        } else {
          misesAJour += 1;
        }
      }

      this.logger.log(
        `Import du catalogue d'activites : ${String(creees)} creee(s), ` +
          `${String(misesAJour)} mise(s) a jour.`,
      );
      return { creees, misesAJour };
    });
  }
}
