import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEnum,
  Matches,
  Validate,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';

import { Theme } from '../users.enums.js';
import { SiFourni } from '../../../common/si-fourni.js';

/**
 * La forme d'un identifiant de fuseau : la MEME expression que le CHECK
 * `ck_user_settings_timezone` de la base.
 *
 * Elle ne dit pas que le fuseau existe - seulement qu'il a l'allure d'un
 * identifiant IANA. Son role est d'ecarter ce que la base refuserait : un
 * decalage numerique (`+01:00`), une chaine vide, des espaces. Sans elle, ces
 * valeurs passeraient le controle d'existence ci-dessous - `Intl` accepte
 * `+01:00` - et echoueraient en base par un 500 au lieu d'un 400.
 */
export const FORMAT_FUSEAU = /^[A-Za-z][A-Za-z0-9_+/-]{1,63}$/;

/**
 * Valide un identifiant de fuseau : la forme, puis l'EXISTENCE.
 *
 * ## POURQUOI `Intl` ET NON UNE LISTE
 *
 * Trois facons de verifier qu'un fuseau existe :
 *
 *  1. **une liste figee dans le code** : fausse a la premiere decision
 *     politique d'un Etat. Les fuseaux naissent, fusionnent et changent de
 *     regles d'heure d'ete ;
 *  2. **`Intl.supportedValuesOf('timeZone')`** : la liste du systeme, 418
 *     valeurs ici. Mesure : elle ne contient PAS `UTC`, qui est un alias de
 *     `Etc/UTC` - or `UTC` est justement la valeur par defaut de la colonne.
 *     Un utilisateur n'aurait pas pu renvoyer son propre fuseau. Elle refuse
 *     aussi les alias historiques que PostgreSQL accepte (`Asia/Calcutta`,
 *     `Europe/Kiev`) ;
 *  3. **le constructeur `Intl.DateTimeFormat`**, retenu : il leve `RangeError`
 *     pour un fuseau inconnu, et accepte les alias comme les noms canoniques -
 *     c'est-a-dire exactement ce que PostgreSQL accepte.
 *
 * Un `try/catch` comme test d'existence n'est pas elegant, mais c'est la seule
 * interface que la plateforme expose pour cette question. La forme, elle, est
 * verifiee avant, par l'expression reguliere.
 *
 * ## LA BASE NE PORTE QU'UN CHECK DE FORME
 *
 * Pour la meme raison : un CHECK devrait interroger `pg_timezone_names`, donc
 * ne serait pas immuable, et PostgreSQL le refuse. Les deux listes ne sont
 * d'ailleurs pas identiques - PostgreSQL en compte 487, Node 418 - et c'est
 * Node qui est ici le plus strict, donc le plus prudent.
 */
@ValidatorConstraint({ name: 'fuseauIana', async: false })
class FuseauIanaValide implements ValidatorConstraintInterface {
  public validate(valeur: unknown): boolean {
    if (typeof valeur !== 'string' || !FORMAT_FUSEAU.test(valeur)) {
      return false;
    }

    try {
      new Intl.DateTimeFormat('en-US', { timeZone: valeur });
      return true;
    } catch {
      // `RangeError` : ce fuseau n'existe pas dans la base de fuseaux du
      // systeme. Aucune autre erreur n'est attendue ici, et l'avaler serait
      // sans consequence - un fuseau refuse par defaut est le bon reflexe.
      return false;
    }
  }

  public defaultMessage(): string {
    return 'timezone doit etre un identifiant IANA connu, par exemple Europe/Paris ou UTC.';
  }
}

/** Code de langue ISO 639-1 : deux lettres minuscules. Meme regle que le
 *  CHECK `ck_user_settings_language`. */
export const FORMAT_LANGUE = /^[a-z]{2}$/;

/** Reglages de l'utilisateur. */
export class SettingsDto {
  @ApiProperty()
  public id!: string;

  @ApiProperty({ example: 'fr' })
  public language!: string;

  @ApiProperty({ enum: Theme, enumName: 'Theme' })
  public theme!: Theme;

  @ApiProperty()
  public notificationsEnabled!: boolean;

  @ApiProperty({
    example: 'Europe/Paris',
    description:
      'Fuseau IANA utilisee pour decouper les journees du suivi. Un repas enregistre a ' +
      '23 h 30 a Paris compte pour ce jour-la, pas pour le lendemain UTC.',
  })
  public timezone!: string;

  @ApiProperty()
  public createdAt!: Date;

  @ApiProperty()
  public updatedAt!: Date;
}

/**
 * Modification **partielle** des reglages (`PATCH`).
 *
 * ## Pourquoi partielle ici, alors que le profil est remplace en entier
 *
 * Ce n'est pas une incoherence, c'est la consequence d'une difference reelle
 * entre les deux tables : **aucun reglage n'est annulable.** `language`,
 * `theme` et `notificationsEnabled` ont tous une valeur par defaut et ne sont
 * jamais nuls.
 *
 * Un champ absent du corps ne peut donc signifier qu'une seule chose - « ne
 * change pas ce reglage » - alors que pour le profil il pouvait vouloir dire
 * « efface ce champ ». L'ambiguite qui imposait un remplacement complet
 * cote profil n'existe pas ici.
 *
 * Et le remplacement serait ici le mauvais choix : changer le theme obligerait
 * a renvoyer la langue, et un client qui l'oublierait la remettrait
 * silencieusement a « fr ».
 *
 * Un corps vide (`{}`) est accepte et ne change rien. C'est volontaire :
 * refuser demanderait au client de distinguer un formulaire inchange d'un
 * formulaire modifie, pour aucun gain.
 */
export class UpdateSettingsDto {
  @ApiPropertyOptional({
    example: 'en',
    description: 'Code de langue ISO 639-1 : deux lettres minuscules.',
  })
  @SiFourni()
  @Matches(FORMAT_LANGUE, {
    message: 'language doit etre un code ISO 639-1 de deux lettres minuscules, par exemple « fr ».',
  })
  public language?: string;

  @ApiPropertyOptional({ enum: Theme, enumName: 'Theme' })
  @SiFourni()
  @IsEnum(Theme)
  public theme?: Theme;

  @ApiPropertyOptional({
    description:
      'Interrupteur general des notifications. Il ne remplace pas le consentement ' +
      '`push_notifications` : le consentement dit ce qui est AUTORISE, ce reglage ce qui ' +
      'est SOUHAITE. Couper le reglage ne retire pas le consentement, et retirer le ' +
      'consentement doit empecher l’envoi quel que soit ce reglage.',
  })
  @SiFourni()
  @IsBoolean()
  public notificationsEnabled?: boolean;

  @ApiPropertyOptional({
    example: 'Europe/Paris',
    description:
      'Identifiant IANA. Valide contre la liste de fuseaux du systeme, pas contre une ' +
      'liste figee dans le code.',
  })
  @SiFourni()
  @Validate(FuseauIanaValide)
  public timezone?: string;
}
