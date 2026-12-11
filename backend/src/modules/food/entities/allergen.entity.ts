import { Check, Column, CreateDateColumn, Entity, Index } from 'typeorm';

import { PrimaryUuidColumn } from '../../../database/primary-uuid.column.js';

/**
 * Allergene de reference.
 *
 * ## ROLE
 *
 * Donner une liste **fermee et nommee** d'allergenes, pour que « lait »,
 * « Lait », « lactose » et « produits laitiers » designent la meme chose. Sans
 * elle, le rapprochement dependait de ce que l'utilisateur avait tape et de ce
 * que le catalogue avait ecrit - c'est le defaut de conception que la migration
 * « Allergenes » corrige.
 *
 * ## LA LISTE N'EST PAS UN CHOIX DE CONCEPTION
 *
 * Ce sont les **14 allergenes a declaration obligatoire** du reglement (UE)
 * n° 1169/2011, annexe II. Les inventer ou les completer au jugement
 * reviendrait a decider ce qui doit etre signale, ce qui n'est ni mon role ni
 * celui de l'application. Les 14 lignes sont semees par la migration.
 *
 * ## TABLE DE REFERENCE, EN LECTURE SEULE
 *
 * Aucune route n'ecrit ici, pour la raison etablie a l'etape 6 pour le
 * catalogue (D-017) : `users` n'a pas de colonne de role, donc une route
 * d'ecriture serait ouverte a tout compte authentifie - et un allergene
 * renomme ou supprime changerait les alertes de **tous** les utilisateurs.
 *
 * ## POURQUOI `synonyms` EST UN TABLEAU, ET NON UNE TABLE
 *
 * Les synonymes servent a resoudre un texte libre - « lactose », « beurre » -
 * vers `milk`. Une table dediee serait plus orthodoxe, mais elle ajouterait
 * une troisieme table pour quatorze lignes de donnees de reference qui ne sont
 * jamais interrogees seules. Le tableau se lit en une passe avec
 * `= ANY(synonyms)`, et un index GIN le rend exact et rapide.
 */
@Entity({ name: 'allergens' })
// Declare ici et non dans la migration seule : un index unique sur une colonne
// simple est exprimable en metadonnees, donc `migration:generate` ne le voit
// plus comme un objet a recreer. L'index GIN sur `synonyms`, lui, n'est pas
// exprimable - classe d'operateurs - et vit dans la migration seule, comme les
// cinq autres mecanismes recenses en D-013.
@Index('allergens_code_unique', ['code'], { unique: true })
// Un code vide rendrait la table inutilisable comme reference. Les codes sont
// ceux d'Open Food Facts, en minuscules et sans accent : la contrainte
// l'impose, pour qu'un import ne cree pas « Milk » a cote de « milk ».
@Check('ck_allergens_code', "code ~ '^[a-z0-9-]{2,60}$'")
@Check('ck_allergens_label', 'length(label_fr) BETWEEN 1 AND 120')
export class Allergen {
  @PrimaryUuidColumn()
  public id!: string;

  /**
   * Identifiant stable, independant de la langue : `milk`, `gluten`, `nuts`.
   *
   * Unique - l'index `allergens_code_unique` est pose par la migration. C'est
   * la cle utilisee par l'import de composition, et c'est pour cela qu'elle ne
   * doit jamais changer : la renommer casserait le rapprochement de toutes les
   * fiches deja importees.
   */
  @Column({ name: 'code', type: 'text' })
  public code!: string;

  /** Libelle affichable. Le francais est la seule langue des textes du projet
   *  aujourd'hui ; voir D-021 et D-023 sur la traduction, qui reste ouverte. */
  @Column({ name: 'label_fr', type: 'text' })
  public labelFr!: string;

  /**
   * Vrai pour les 14 allergenes a declaration obligatoire.
   *
   * La colonne existe parce que la liste pourrait un jour s'etendre a des
   * allergenes non reglementes - sarrasin, kiwi - sur demande d'utilisateurs.
   * Il faudra alors pouvoir distinguer ce que la loi impose de ce que
   * l'application ajoute, notamment pour dire d'ou vient l'information.
   */
  @Column({ name: 'is_regulated', type: 'boolean', default: true })
  public isRegulated!: boolean;

  /**
   * Formulations qui designent cet allergene dans un texte libre.
   *
   * Sert a resoudre `user_allergies.allergy_name` vers cette reference. Le
   * rapprochement est **exact** sur le texte replie (minuscules, sans accent),
   * et non approchant : « lait » doit resoudre vers `milk`, mais « laitue » ne
   * doit surtout pas.
   */
  @Column({ name: 'synonyms', type: 'text', array: true, default: () => "'{}'" })
  public synonyms!: string[];

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  public createdAt!: Date;
}
