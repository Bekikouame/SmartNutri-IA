/**
 * Échappement des métacaractères de `LIKE` — correction du 2026-12-11.
 *
 * ## LE DEFAUT CORRIGE
 *
 * La recherche du catalogue interpolait le terme de l'utilisateur dans un
 * motif `ILIKE '%' || terme || '%'`. Le terme était bien un **paramètre lié**,
 * donc aucune injection SQL n'était possible — mais `%` et `_` sont les
 * métacaractères de `LIKE`, et un paramètre lié ne les neutralise pas.
 *
 * Mesuré sur le catalogue réel de 5 232 fiches :
 *
 * | Requête | Résultat avant correction |
 * |---|---|
 * | `q=%%` | **5 232 fiches** — tout le catalogue |
 * | `q=_` | **5 232 fiches** — `_` correspond à n'importe quel caractère |
 *
 * Deux conséquences, et la seconde est la plus gênante :
 *
 *  1. un client obtient le catalogue entier en contournant l'intention du
 *     filtre ;
 *  2. le **tri** est faussé. Les rangs « commence par » et « contient »
 *     reposent eux aussi sur `LIKE` : avec un `%` dans le terme, tout tombe au
 *     rang 1, et l'ordre des résultats n'a plus de sens.
 *
 * ## CE QUI EST ECHAPPE, ET DANS QUEL ORDRE
 *
 * Trois caractères, et l'ordre n'est pas indifférent : la barre oblique
 * inverse **d'abord**, sinon les barres ajoutées devant `%` et `_` seraient
 * elles-mêmes échappées au passage, et le motif doublerait ses barres.
 *
 * | Caractère | Sens dans `LIKE` | Devient |
 * |---|---|---|
 * | `\` | caractère d'échappement | `\\` |
 * | `%` | « n'importe quelle suite » | `\%` |
 * | `_` | « n'importe quel caractère » | `\_` |
 *
 * ## LE TERME BRUT RESTE NECESSAIRE
 *
 * `word_similarity` et l'opérateur `%>` comparent des **trigrammes**, pas des
 * motifs : leur passer le terme échappé changerait la comparaison — les barres
 * obliques ajoutées compteraient comme des caractères du mot. Les deux formes
 * coexistent donc, et l'appelant lie deux paramètres : le terme brut pour la
 * similarité, le motif échappé pour `LIKE`.
 */

/**
 * Rend un terme utilisable comme motif `LIKE` littéral.
 *
 * @param terme ce que l'utilisateur a tapé
 * @returns le même texte, ses métacaractères neutralisés
 *
 * À utiliser **avec** `ESCAPE '\'` dans la requête : sans cette clause,
 * PostgreSQL applique bien la barre oblique inverse par défaut, mais le dire
 * explicitement protège d'un changement de réglage de serveur.
 */
export function echapperMotifLike(terme: string): string {
  return terme.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}
