-- ===========================================================================
-- Creation de la base de TEST, distincte de la base de developpement.
--
-- POURQUOI DEUX BASES
-- Les tests d'integration vident et recreent des tables. S'ils s'executaient
-- sur la base de developpement, chaque lancement de la suite de tests
-- detruirait les donnees de travail. La separation est une exigence de
-- l'etape 2 et une protection, pas une commodite.
--
-- Ce script n'est execute qu'a la PREMIERE initialisation du volume Docker.
-- Pour le rejouer : docker compose down -v && docker compose up -d
-- ===========================================================================

-- `template0` plutot que `template1` : garantit une base vierge, sans objet
-- herite d'une personnalisation locale du gabarit par defaut.
CREATE DATABASE smartnutri_test
  WITH TEMPLATE template0
       ENCODING 'UTF8'
       LC_COLLATE 'C'
       LC_CTYPE 'C';

COMMENT ON DATABASE smartnutri_test IS
  'Base de test de SmartNutri AI. Contenu jetable : toute suite de tests peut la vider.';

COMMENT ON DATABASE smartnutri_dev IS
  'Base de developpement de SmartNutri AI.';
