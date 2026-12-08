/** Enumerations du module Intelligence artificielle. */

/**
 * Etat d'une analyse IA.
 *
 * Deux valeurs sont **non terminales** (`pending`, `processing`) et deux sont
 * **terminales** (`completed`, `failed`). Cette distinction n'est pas
 * decorative : elle est inscrite dans deux contraintes de la table
 * `ai_analyses` (voir `ai-analysis.entity.ts`) :
 *
 *  - un index unique partiel sur les etats non terminaux empeche deux
 *    traitements simultanes de la meme image (§8 du cahier des charges) ;
 *  - un CHECK impose que tout etat terminal porte une date, et que `failed`
 *    porte un message d'erreur.
 */
export const ANALYSIS_STATUS_ENUM_NAME = 'analysis_status';
export enum AnalysisStatus {
  Pending = 'pending',
  Processing = 'processing',
  Completed = 'completed',
  Failed = 'failed',
}

/** Les deux etats pendant lesquels une image est consideree comme deja prise
 *  en charge. Utilise par l'index unique partiel anti-double-traitement. */
export const NON_TERMINAL_ANALYSIS_STATUSES: readonly AnalysisStatus[] = [
  AnalysisStatus.Pending,
  AnalysisStatus.Processing,
];
