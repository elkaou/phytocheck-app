# PhytoCheck 1.3.9 — délais d’utilisation par usage

La version de l’application est portée à **1.3.9 pour Android et iOS**. Le compteur de recherches, les abonnements et les identifiants de l’application ne sont pas modifiés. Aucun build, aucune publication sur les stores et aucune synchronisation du dossier Windows n’ont été lancés.

## Ce qui change dans l’application

Les usages autorisés restent séparés des usages retirés. Un usage retiré dont le délai d’utilisation est encore valide peut être présenté dans une catégorie distincte « stocks utilisables ». Cela ne réautorise ni le produit ni tous ses usages.

La fiche d’un usage distingue le retrait, la fin de distribution et la fin d’utilisation incluse. Une date absente ou incohérente produit un avertissement invitant à vérifier la décision ANSES, jamais un délai de grâce inventé. La date d’une décision n’est pas assimilée systématiquement à une date de retrait. Un permis de commerce parallèle retiré n’hérite pas automatiquement du délai du produit de référence.

La recherche par culture classe les résultats selon les usages correspondant réellement à la culture et à la cible sélectionnées. Les produits autorisés, les stocks encore utilisables et les résultats historiques restent distingués. Le filtre de cible est appliqué avant de déterminer s’il reste des usages autorisés. La culture choisie est conservée lors de l’ouverture des usages de la fiche.

Dans Stock, les résumés réglementaires sont précalculés par AMM et par date. La liste virtualisée est conservée ; les dates et les conditions de tous les usages ne sont pas reparcourues pour chaque carte lors du défilement. Le nom commercial approuvé sur l’étiquette n’est pas remplacé par le nom principal.

Les logos Abeille et Serre ainsi que leur interactivité sont conservés. Les nouvelles lignes de détail utilisent le logo Abeille seul, sans ajouter le mot à côté. Les conditions de DAR en jours ou en stade BBCH restent distinctes.

## Exemples vérifiés

**Fosburi, AMM 2080145.** Pour les usages blé et orge, le retrait est daté du 10 décembre 2025, la fin de distribution du 10 juin 2026 et la fin d’utilisation du **10 décembre 2026 inclus**, et non du 31 décembre. Les deux usages affichent leur DAR en stade BBCH 13. [1]

**Fosfocymstar, AMM 2160016.** Les deux lignes vigne/mildiou conservent leurs conditions distinctes : BBCH 69 et 28 jours. Leur retrait est daté du 31 octobre 2025, la fin de distribution du 30 avril 2026 et la fin d’utilisation du 30 avril 2027 inclus. Les noms secondaires IGLOO, AGENDA et AVANT FLASH restent rattachés à cette AMM. [2]

Ces quatre lignes ont fait l’objet de compléments vérifiés sur E-Phy le 2 décembre 2026. Ce ne sont pas les résultats d’un audit exhaustif de toutes les décisions de retrait. Le délai de grâce dépend de la décision compétente ; il n’est pas automatique. [3] [4]

## Conversion et mise à jour des données

Le convertisseur Python conserve les champs historiques et les 80 621 lignes du jeu embarqué. Il ajoute les dates disponibles, une identité stable par ligne et les informations réglementaires utiles. Deux lignes d’un même usage avec des DAR différents ne sont pas fusionnées. Les compléments vérifiés sont conservés dans le manifeste et réappliqués seulement aux lignes correspondantes lors des conversions ultérieures.

Le manifeste passe au schéma 2 et identifie la révision par une empreinte. Le téléchargement des trois fichiers réglementaires principaux est effectué dans un dossier de révision séparé. Les fichiers sont validés avant que le pointeur actif soit remplacé. Un échec ne doit donc pas mélanger les nouveaux produits avec d’anciens usages.

Les anciens caches restent lisibles, avec un état prudent lorsque les nouvelles dates sont absentes. Les anciennes révisions du cache sont conservées jusqu’à son nettoyage explicite : leur accumulation peut augmenter l’espace disque au fil des mises à jour.

Le script `scripts/update-ephy.ps1` transmet la date de la source à la conversion et conserve la publication complète des données. Il n’a pas été exécuté sur Windows dans cette session.

**La date source du jeu embarqué reste celle du manifeste existant, le 15 avril 2026.** Cet enrichissement ne remplace pas intégralement le catalogue par l’export officiel du 24 novembre 2026. Il ne faut donc pas présenter le jeu comme une mise à jour exhaustive au 2 décembre. L’archive contient les trois fichiers principaux cohérents avec son manifeste ; si un dossier local contient un catalogue plus récent, conserver une sauvegarde et le reconvertir avec le nouveau convertisseur plutôt que mélanger les fichiers de deux révisions.

## Performances et validation

La création de l’index et les recherches ont été mesurées avec le script `scripts/benchmark-usage-regulatory.ts`, sur Node dans le sandbox. Ce n’est pas une mesure du rendu, du défilement ou du démarrage sur un téléphone Android ou iOS.

Après réutilisation d’un collateur français partagé, les médianes sans cache pour le mode incluant tous les statuts sont de 8,2 ms sur Fraisier/Herbicide, 16,9 ms sur Blé/Herbicide et 5,5 ms sur Crucifères oléagineuses/Insecticide. Les recherches déjà en cache sont inférieures à 0,003 ms. La construction de l’index est mesurée à environ 140 ms.

Le fichier d’usages enrichi occupe environ 28,2 Mo. Il contient davantage d’informations qu’auparavant : il existe donc un coût de taille et de chargement. La mise en cache, les résumés mémorisés et le tri optimisé limitent le travail répété, mais la fluidité native et le coût du premier chargement restent à valider sur appareil réel.

Les 150 tests ciblés de la dernière validation réussissent. Les 15 tests Python de conversion réussissent, et TypeScript ne signale pas d’erreur. La suite globale comporte 313 tests réussis, un test ignoré et un échec **préexistant** : `legal-source-content.test.ts` attend le 9 octobre 2026 dans tous les documents alors que la politique de confidentialité est déjà datée du 14 novembre 2026 dans le checkpoint précédent. Ni les documents légaux ni ce test n’ont été modifiés pour masquer cet écart.

Les fiches et les fenêtres d’usages Fosburi/Fosfocymstar ont été contrôlées dans l’aperçu : les trois échéances, les liens vers E-Phy et les deux conditions DAR distinctes sont affichés. Le rendu des fiches et de l’écran Recherche a également été inspecté au format 390 × 844.

## Installation et annonce de version

Un nouveau build est nécessaire pour installer ce moteur et ces écrans. Après installation, les mises à jour des dates passant par le nouveau format pourront être téléchargées sans reconstruire l’application ; les changements de code exigeront toujours un nouveau build.

Les versions Expo, `package.json` et les deux versions racines de `package-lock.json` sont toutes à 1.3.9. L’écran À propos lit la version Expo. Le verrou pnpm et les versions des dépendances restent inchangés.

`app-version.json` continue volontairement d’annoncer **1.3.8**, dernière version déclarée disponible sur les stores. Le champ `latestVersion` doit passer à 1.3.9 dans le dépôt de données lorsque cette version est réellement disponible, pour ne pas inviter les utilisateurs à installer une version qui n’est pas encore publiée.

## Références

[1]: https://ephy.anses.fr/ppp/fosburi "E-Phy ANSES — Fosburi et échéances par usage"
[2]: https://ephy.anses.fr/ppp/fosfocymstar "E-Phy ANSES — Fosfocymstar et échéances par usage"
[3]: https://eur-lex.europa.eu/legal-content/FR/TXT/HTML/?uri=CELEX:02009R1107-20260616 "Règlement 1107/2009 — article 46 relatif aux délais de grâce"
[4]: https://www.anses.fr/system/files/Note_info_delais_grace_avril2022.pdf "ANSES — note d’information sur les délais de grâce"
