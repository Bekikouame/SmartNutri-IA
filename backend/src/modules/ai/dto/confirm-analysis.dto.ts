import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsUUID,
  Matches,
  ValidateNested,
} from 'class-validator';

import { FORMAT_QUANTITE } from '../../meals/dto/meal-item.dto.js';

/** Plafond du nombre de lignes confirmees en un appel. Genereux : il attrape
 *  une boucle cliente partie de travers, pas une saisie humaine. */
export const CONFIRMATION_LIGNES_MAX = 50;

/** Une ligne que l'utilisateur confirme vraiment avoir mangee. */
export class ConfirmedItemDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'Fiche du CATALOGUE, obligatoire. Une detection sans correspondance ne ' +
      'peut pas etre confirmee telle quelle : les valeurs nutritionnelles ' +
      'viennent du catalogue, et il n’y a rien a calculer sans fiche.',
  })
  @IsUUID()
  public foodItemId!: string;

  @ApiProperty({
    type: String,
    description:
      'Quantite reellement consommee, en grammes. C’est la valeur de ' +
      'L’UTILISATEUR, pas celle estimee par le moteur.',
    example: '180.00',
  })
  @Matches(FORMAT_QUANTITE, {
    message:
      'quantityG doit etre un nombre positif avec au plus 2 decimales, ' +
      'transmis en chaine de caracteres.',
  })
  public quantityG!: string;
}

/**
 * Validation par l'utilisateur des resultats d'une analyse.
 *
 * ## COMMENT CE SEUL CORPS COUVRE LES CINQ ACTIONS DU §7
 *
 * Le cahier des charges enumere ce que l'utilisateur doit pouvoir faire a
 * l'etape 5 du flux metier. Aucune de ces actions n'a besoin de sa propre
 * route : toutes s'expriment par **ce que le client envoie**.
 *
 * | Action demandee (§7) | Comment elle s'exprime ici |
 * |---|---|
 * | Confirmer un aliment | la ligne figure dans `items` |
 * | Modifier un aliment | `foodItemId` differe de celui rapproche par le moteur |
 * | Corriger la quantite | `quantityG` differe de `estimatedQuantityG` |
 * | Supprimer une detection erronee | la ligne est **absente** de `items` |
 * | Ajouter un aliment non detecte | une ligne sans detection correspondante |
 *
 * C'est la conception la plus honnete des deux possibles. L'alternative - des
 * routes `PATCH`/`DELETE` sur chaque detection - laisserait croire que
 * l'utilisateur **corrige** le resultat du moteur. Il ne le corrige pas : les
 * lignes de `detected_foods` restent intactes, comme trace de ce que le moteur
 * avait propose. L'utilisateur declare ce qu'il a mange, ce qui est autre
 * chose, et cela produit des lignes dans `meal_items`.
 *
 * ## POURQUOI AUCUN `detectedFoodId`
 *
 * Il serait naturel de rattacher chaque ligne confirmee a la detection dont
 * elle vient. `meal_items` n'a pas de colonne pour cela (§5.10), et en ajouter
 * une demanderait une migration, donc votre accord. Accepter le champ sans le
 * conserver serait pire que de ne pas l'accepter : le client croirait que la
 * tracabilite existe.
 *
 * ## POURQUOI UNE LISTE VIDE EST REFUSEE
 *
 * « Rien de tout cela n'est juste » n'est pas une confirmation. Le repas
 * passerait a `confirmed` sans aucun aliment, donc compte comme mange avec zero
 * calorie dans les resumes de l'etape 11. Pour abandonner un repas, le statut
 * `discarded` existe deja.
 */
export class ConfirmAnalysisDto {
  @ApiProperty({
    type: [ConfirmedItemDto],
    description: 'Les lignes retenues. Au moins une.',
  })
  @IsArray()
  @ArrayMinSize(1, {
    message:
      'Au moins un aliment doit etre confirme. Pour abandonner ce repas, ' +
      'utilisez PATCH /meals/{id}/status avec le statut « discarded ».',
  })
  @ArrayMaxSize(CONFIRMATION_LIGNES_MAX)
  @ValidateNested({ each: true })
  @Type(() => ConfirmedItemDto)
  public items!: ConfirmedItemDto[];
}
