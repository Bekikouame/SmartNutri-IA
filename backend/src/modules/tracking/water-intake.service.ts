import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { verifierInstant } from '../../common/utils/dates.js';
import { DailySummariesService } from './daily-summaries.service.js';
import type {
  CreateWaterIntakeDto,
  UpdateWaterIntakeDto,
  WaterIntakeDto,
  WaterIntakePageDto,
} from './dto/water-intake.dto.js';
import { PAGE_TAILLE_DEFAUT, type SearchTrackingDto } from './dto/search-tracking.dto.js';
import { WaterIntake } from './entities/water-intake.entity.js';
import { fenetreDeJours, joursDesInstants } from './jour.js';

/** Une ligne de prise d'eau telle que la requete de lecture la renvoie. */
interface LignePrise {
  readonly id: string;
  readonly quantity_ml: number;
  readonly consumed_at: Date;
  readonly created_at: Date;
  readonly total_rows?: string;
}

/**
 * Prises d'eau.
 *
 * ## LES DOUBLONS SONT DES DONNEES, PAS DES ERREURS
 *
 * Le §5.18 le dit : « Un utilisateur peut avoir plusieurs enregistrements par
 * jour. » Il n'y a donc aucune unicite, et **deux prises identiques a la meme
 * seconde sont toutes les deux conservees** : deux verres bus coup sur coup
 * sont un usage normal.
 *
 * On pourrait vouloir deviner un double envoi accidentel et refuser le second.
 * C'est refuse ici : le serveur ne peut pas distinguer un double clic d'un
 * second verre, et se tromper signifie **perdre une donnee saisie**. Un test
 * de bout en bout fige ce comportement, parce qu'un futur « garde-fou
 * anti-doublon » serait une regression.
 *
 * Le cumul journalier n'est jamais incremente en place : il est recalcule
 * depuis ces lignes, ce qui rend le recalcul idempotent (§5.19).
 *
 * ## CHAQUE ECRITURE RECALCULE SA JOURNEE
 *
 * Sinon `daily_summaries` serait une photographie perimee. Une modification de
 * l'instant peut toucher **deux** journees : l'ancienne et la nouvelle. Les
 * deux sont recalculees.
 */
@Injectable()
export class WaterIntakeService {
  private readonly logger = new Logger(WaterIntakeService.name);

  constructor(
    @InjectRepository(WaterIntake)
    private readonly prises: Repository<WaterIntake>,
    private readonly resumes: DailySummariesService,
  ) {}

  /**
   * Enregistre une prise d'eau, puis recalcule sa journee.
   *
   * @param userId proprietaire, issu du jeton
   * @param dto quantite et instant
   * @throws {BadRequestException} instant invalide ou dans le futur
   */
  public async create(userId: string, dto: CreateWaterIntakeDto): Promise<WaterIntakeDto> {
    verifierInstant(dto.consumedAt, 'consumedAt', {
      motifFutur: 'Une prise d’eau constate ce qui a ete bu, elle ne le planifie pas.',
    });

    const creees = await this.prises.manager.query<LignePrise[]>(
      `INSERT INTO water_intake (user_id, quantity_ml, consumed_at)
            VALUES ($1, $2, $3::timestamptz)
         RETURNING id, quantity_ml, consumed_at, created_at`,
      [userId, dto.quantityMl, dto.consumedAt],
    );

    const creee = creees[0];
    if (creee === undefined) {
      // Inatteignable : une insertion sans condition rend toujours sa ligne.
      throw new Error("L'insertion de la prise d'eau n'a renvoye aucune ligne.");
    }

    await this.resumes.recalculerJoursSansEchouer(
      userId,
      await joursDesInstants(this.prises.manager, userId, [creee.consumed_at]),
    );

    this.logger.log(`Prise d'eau ${creee.id} enregistree.`);
    return versDto(creee);
  }

  /** Historique des prises, de la plus recente a la plus ancienne. */
  public async search(userId: string, dto: SearchTrackingDto): Promise<WaterIntakePageDto> {
    const fenetre = fenetreDeJours('w.consumed_at', dto, [userId]);
    const conditions = ['w.user_id = $1', ...fenetre.conditions];
    const parametres = fenetre.parametres;

    const limit = dto.limit ?? PAGE_TAILLE_DEFAUT;
    const offset = dto.offset ?? 0;

    const lignes = await this.prises.manager.query<LignePrise[]>(
      `SELECT w.id, w.quantity_ml, w.consumed_at, w.created_at, count(*) OVER () AS total_rows
         FROM water_intake w
        WHERE ${conditions.join(' AND ')}
        ORDER BY w.consumed_at DESC, w.id DESC
        LIMIT $${String(parametres.length + 1)} OFFSET $${String(parametres.length + 2)}`,
      [...parametres, limit, offset],
    );

    return {
      items: lignes.map(versDto),
      total: Number(lignes[0]?.total_rows ?? 0),
      limit,
      offset,
    };
  }

  /** Lit une prise. 404 si elle n'existe pas ou appartient a un autre compte. */
  public async read(userId: string, intakeId: string): Promise<WaterIntakeDto> {
    return versDto(await this.lireLigneOuEchouer(userId, intakeId));
  }

  /**
   * Modifie une prise, puis recalcule la ou les journees touchees.
   *
   * @throws {BadRequestException} aucun champ fourni, ou instant invalide
   * @throws {NotFoundException} prise inconnue ou appartenant a un autre compte
   */
  public async update(
    userId: string,
    intakeId: string,
    dto: UpdateWaterIntakeDto,
  ): Promise<WaterIntakeDto> {
    if (dto.quantityMl === undefined && dto.consumedAt === undefined) {
      throw new BadRequestException(
        'Aucun champ a modifier : fournissez quantityMl, consumedAt, ou les deux.',
      );
    }

    if (dto.consumedAt !== undefined) {
      verifierInstant(dto.consumedAt, 'consumedAt', {
        motifFutur: 'Une prise d’eau constate ce qui a ete bu, elle ne le planifie pas.',
      });
    }

    const avant = await this.lireLigneOuEchouer(userId, intakeId);

    const [rendues] = await this.prises.manager.query<[LignePrise[], number]>(
      `UPDATE water_intake w
          SET quantity_ml = coalesce($3::integer, w.quantity_ml),
              consumed_at = coalesce($4::timestamptz, w.consumed_at)
        WHERE w.id = $2 AND w.user_id = $1
     RETURNING w.id, w.quantity_ml, w.consumed_at, w.created_at`,
      [userId, intakeId, dto.quantityMl ?? null, dto.consumedAt ?? null],
    );

    const modifiee = rendues[0];

    if (modifiee === undefined) {
      // Inatteignable : la ligne vient d'etre lue dans la meme requete HTTP.
      throw new NotFoundException(`Prise d'eau ${intakeId} introuvable.`);
    }

    // DEUX journees peuvent etre fausses : celle qu'on quitte et celle qu'on
    // rejoint. Les recalculer toutes les deux est la seule facon de ne pas
    // laisser un cumul perime derriere soi.
    await this.resumes.recalculerJoursSansEchouer(
      userId,
      await joursDesInstants(this.prises.manager, userId, [
        avant.consumed_at,
        modifiee.consumed_at,
      ]),
    );

    return versDto(modifiee);
  }

  /** Supprime une prise, puis recalcule sa journee. */
  public async remove(userId: string, intakeId: string): Promise<void> {
    const ligne = await this.lireLigneOuEchouer(userId, intakeId);

    await this.prises.manager.query(`DELETE FROM water_intake WHERE id = $2 AND user_id = $1`, [
      userId,
      intakeId,
    ]);

    await this.resumes.recalculerJoursSansEchouer(
      userId,
      await joursDesInstants(this.prises.manager, userId, [ligne.consumed_at]),
    );

    this.logger.log(`Prise d'eau ${intakeId} supprimee.`);
  }

  /** Lit une ligne, ou leve 404. */
  private async lireLigneOuEchouer(userId: string, intakeId: string): Promise<LignePrise> {
    const lignes = await this.prises.manager.query<LignePrise[]>(
      `SELECT w.id, w.quantity_ml, w.consumed_at, w.created_at
         FROM water_intake w
        WHERE w.id = $2 AND w.user_id = $1`,
      [userId, intakeId],
    );

    const ligne = lignes[0];
    if (ligne === undefined) {
      // 404 et non 403 : un 403 confirmerait que l'identifiant existe ailleurs.
      throw new NotFoundException(`Prise d'eau ${intakeId} introuvable.`);
    }

    return ligne;
  }
}

/** Traduit une ligne en DTO. */
function versDto(ligne: LignePrise): WaterIntakeDto {
  return {
    id: ligne.id,
    quantityMl: Number(ligne.quantity_ml),
    consumedAt: ligne.consumed_at,
    createdAt: ligne.created_at,
  };
}
