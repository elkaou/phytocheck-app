# PhytoCheck 1.3.9 — cartes allégées et recherche par composition

Les résultats par nom, AMM, matière active et culture n’affichent plus systématiquement le nombre d’usages autorisés ni l’explication générale des délais sur chaque carte. Les résultats d’une recherche photo simple utilisent ce même écran.

Une alerte concise apparaît seulement lorsqu’un usage présente une fin d’utilisation connue, encore à venir ou valable le jour même, et strictement inférieure à un an calendaire par rapport au jour français courant. Une date exactement à un an ne déclenche pas l’alerte. S’il existe plusieurs échéances valides, la plus proche est affichée. L’alerte vise « certains usages » et ne constitue pas une autorisation globale du produit. Les informations détaillées restent accessibles dans les usages.

Le clic sur les substances actives de Fosburi recherche toujours un ensemble exact de substances, sans matière supplémentaire et sans comparer les concentrations. Il inclut désormais les correspondances retirées dans le calcul, puis vérifie les vrais statuts d’usage. Les produits avec usages autorisés et les produits retirés avec stocks encore utilisables sont affichés dans des groupes distincts. Les produits dont aucun usage n’est confirmé utilisable, notamment les usages expirés, restent exclus de cette page. Les noms principaux et secondaires, ainsi que leur association au nom réellement enregistré en stock, restent distincts.

**ANKORA, AMM 2230520**, apparaît au 2 décembre 2026 avec la fin d’utilisation du 10 décembre 2026 inclus sur blé et orge. Le produit conserve le badge « Retiré ». Les dates ont été vérifiées sur sa fiche officielle E-Phy : https://ephy.anses.fr/ppp/ankora . Après le 10 décembre, ses usages ne justifient plus son affichage dans la catégorie des stocks utilisables.

Les résumés sont mémorisés par AMM et par jour. Le changement de jour ne relance ni le scan du catalogue de composition ni le compteur. Les résultats de composition s’affichent par lots de 20. La version reste **1.3.9** et les traitements de quota restent inchangés.

Les contrôles visuels ont confirmé l’absence de bandeau sur les cartes ordinaires de la recherche CYTHRINE, l’alerte proche sur ANKORA, et l’apparition d’ANKORA après le clic sur la composition de Fosburi. Les tests spécifiques couvrent les limites calendaires, l’expiration inclusive, les noms commerciaux, les comparaisons exactes de substances, les anciens caches et les permis de commerce parallèle.

Pour synchroniser, utiliser l’archive cumulative corrigée, qui remplace celle du premier checkpoint 1.3.9. Elle inclut aussi les fichiers du moteur réglementaire précédent et le jeu principal cohérent avec son manifeste. Ce jeu conserve sa date source antérieure : il ne s’agit pas d’une actualisation intégrale de toutes les données E-Phy. Ne pas mélanger ses usages et son manifeste avec des fichiers produits ou risques d’une autre révision ; si le dossier local contient une source plus récente, sauvegarder ce jeu puis le reconvertir avec le nouveau convertisseur.

Aucun nouveau build ni aucune publication sur les stores n’ont été lancés. Un build incluant ce checkpoint sera nécessaire pour retrouver ces changements sur Android et iOS.
