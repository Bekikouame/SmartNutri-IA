import { echapperMotifLike } from './like.js';

/**
 * L'échappement des métacaractères de `LIKE`.
 *
 * Fonction pure, donc testable au caractère près — et c'est utile : l'ordre
 * des remplacements est la seule chose qui peut se tromper ici, et elle se
 * tromperait silencieusement.
 */
describe('echapperMotifLike', () => {
  it('laisse un terme ordinaire intact', () => {
    expect(echapperMotifLike('creme fraiche')).toBe('creme fraiche');
    expect(echapperMotifLike('Bœuf haché 5%')).not.toBe('Bœuf haché 5%');
  });

  it('neutralise le pourcent', () => {
    // Le défaut mesuré : `q=%%` renvoyait les 5 232 fiches du catalogue.
    expect(echapperMotifLike('%')).toBe('\\%');
    expect(echapperMotifLike('%%')).toBe('\\%\\%');
    expect(echapperMotifLike('lait 30%')).toBe('lait 30\\%');
  });

  it('neutralise le tiret bas', () => {
    // `_` correspond à n'importe quel caractère : `q=_` renvoyait tout aussi.
    expect(echapperMotifLike('_')).toBe('\\_');
    expect(echapperMotifLike('a_b')).toBe('a\\_b');
  });

  it('neutralise la barre oblique inverse AVANT le reste', () => {
    // L'ordre est la seule subtilité. En échappant `%` d'abord, la barre
    // ajoutée devant lui serait ensuite échappée à son tour, et le motif
    // porterait deux barres au lieu d'une.
    expect(echapperMotifLike('\\')).toBe('\\\\');
    expect(echapperMotifLike('\\%')).toBe('\\\\\\%');
  });

  it('traite une chaine vide sans rien ajouter', () => {
    expect(echapperMotifLike('')).toBe('');
  });

  it('n’est pas une protection contre l’injection SQL', () => {
    // Elle ne prétend pas l'être : le terme est un paramètre LIE, et c'est ce
    // qui protège de l'injection. Cette fonction ne traite que les
    // métacaractères de LIKE, et laisse donc les apostrophes telles quelles.
    expect(echapperMotifLike("d'avoine")).toBe("d'avoine");
    expect(echapperMotifLike("'; DROP TABLE users; --")).toBe("'; DROP TABLE users; --");
  });
});
