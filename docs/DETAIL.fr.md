# Standard mode (WSL native) — 2.4.0

Auteur : shuoli-roy · Dépôt : https://github.com/shuoli-roy/dsh-standard-wsl

Standard mode (WSL native) est un preset d’agent facultatif `standard-wsl` pour DSH sous Windows avec WSL2. Bash, fichiers, recherche, Python et Node destinés au modèle s’exécutent dans Linux ; Windows conserve l’interface, les connexions de modèles, les identifiants, les sessions et le terminal manuel. Aucun repli vers les outils Windows n’est fourni, et le bundle n’installe ni identifiants, ni images de distribution, ni environnements d’exécution.

## Installation

1. Ouvrez **Plugins → Add plugin** dans la barre latérale gauche.
2. Recommandé : installez l’adresse Git épinglée à un commit complet de 40 caractères :
   `git+https://github.com/shuoli-roy/dsh-standard-wsl.git#<commit complet de 40 caractères>`
   Les pages de versions du dépôt fournissent l’adresse avec le SHA complet réel.
3. Vous pouvez aussi télécharger le `.tgz` depuis **Releases** et l’installer par la même entrée. Les copies Git se mettent à jour en un clic depuis la page du plugin ; les copies `.tgz` et Release doivent être mises à jour manuellement.

Nécessite Windows avec WSL2 et une distribution Linux installée dont l’utilisateur par défaut n’est pas root. Après l’installation, démarrez une **nouvelle** session et sélectionnez explicitement **Standard mode (WSL native)** ; le bundle ne le sélectionne pas globalement et ne modifie pas le preset Windows standard. Choisissez un espace de travail Linux existant via `\\wsl.localhost\<distro>\<chemin Linux>` dans le sélecteur d’espaces de travail. Les projets Windows restent utilisables via `/mnt/<drive>/...`, avec un avertissement drvfs/9p et des performances moindres ; ext4 est recommandé.

Avant de supprimer l’ancien paquet `dsh-standard-wsl-roy` (2.3.1), terminez le travail actif et sauvegardez le profil ainsi que l’archive précédente. Ne montez pas les deux paquets à la fois. Les identifiants de lignes, l’identifiant de preset `standard-wsl` et les clés de configuration restent identiques, mais les noms de modules sont passés de `dsh-standard-wsl-roy/...` à `dsh-standard-wsl/...`. Les surcharges de profil existantes qui citent l’ancien chemin de module doivent mettre à jour le préfixe `name:` ; celles indexées par identifiant de ligne restent valides. Pour des patchs de profil modifiés à la main, il ne s’agit pas d’une migration automatique vérifiée.

## Réglages et stratégie

Ouvrez **Plugins → Standard mode (WSL native)** dans la barre latérale, puis sa page Settings. La page du plugin propose les **WSL policy settings** et le panneau de mise à jour. L’éditeur de stratégie modifie la ligne `wsl-policy-settings` :

- **defaultMode** — `workspace-write` (par défaut), `read-only`, `danger-full-access`, ou la valeur non définie « Use preset default ». Sa priorité est la plus basse : une escalade approuvée par appel prime sur le `sandbox/mode` explicite de la session, qui prime sur `defaultMode`.
- **windowsWritableRoots** — répertoires inscriptibles supplémentaires, un chemin absolu par ligne, par exemple un répertoire `node_modules` relu du profil Windows ou un répertoire Linux `/home/...`. Vide signifie aucun. Les chemins sont validés dans la distribution ; les alias de liens symboliques, chemins absents, entrées mal formées et racines système ou temporaires protégées sont refusés. Les écritures hors de l’espace de travail, de `/tmp` et des racines accordées sont refusées et ne sont pas retentées avec des permissions plus larges.

La page Settings affiche les valeurs effectives et indique si elles proviennent d’une surcharge utilisateur ou du défaut du preset ; elle signale les déploiements en lecture seule, les écritures refusées et les conflits de révision. Une session qui sélectionne explicitement `danger-full-access` n’est pas confinée et n’est pas restreinte par le preset ; le rapport de démarrage émet un avertissement. `DSH_WSL_DEFAULT_MODE` et `DSH_WSL_WRITABLE_ROOTS` servent de repli pour l’environnement de lancement lorsque la ligne laisse les champs non définis. Modifier un patch de profil remplace tout l’objet de configuration : conservez les deux champs si vous empruntez cette voie.

## Fonctionnalités et limites

- Bash, outils de fichiers, recherche native WSL, Python, Node et sondes de dépendances s’exécutent dans la distribution WSL2 sélectionnée. Le `dsh-tool-bash` standard passe par l’interface shell WSL ; la recherche reste native WSL car la ligne de recherche standard lance `rg.exe` sous Windows.
- Windows conserve l’interface, les connexions de modèles, les identifiants, les sessions et le **terminal graphique manuel**. Le terminal de la barre latérale reste le terminal Windows standard ; lancez vous-même `wsl.exe` pour un shell Linux interactif. `document_render`, `document_convert` et `document_recalculate` sont volontairement indisponibles car l’outil Office de l’hôte exécute LibreOffice sous Windows ; `load_workspace_dependencies` renvoie Python et les paquets Office de la distribution.
- Commandes : `/wsl-environment` décrit l’environnement de démarrage, `/wsl-path <path>` convertit les écritures Linux et Windows/UNC, et `/wsl-doctor` fournit des diagnostics en lecture seule. `--probe` est un test d’écriture jetable explicite et unique qui nettoie et signale les échecs. L’installation de la chaîne d’outils est manuelle : le bundle n’exécute jamais sudo, n’installe pas de paquets système et ne télécharge pas d’environnements d’exécution. Si `bubblewrap` manque, le mode confiné échoue de manière fermée.
- Sécurité : les répertoires sélectionnés ne sont jamais redirigés silencieusement ; l’espace de travail d’origine reste la racine d’autorisation après `cd` ; les écritures de fichiers conservent les contrôles realpath, version et publication atomique ; Bash confiné masque l’interopérabilité Windows. Aucun service hôte, route de modèle ou identifiant sans rapport n’est modifié.
- Pour les liens de fichiers ouverts sous Windows : les sessions WSL peuvent utiliser l’interrupteur **WSL file links** de DSH UI Enhancement (Windows Desktop uniquement, activé par défaut, Ubuntu par défaut). Il ne mappe que l’aperçu/l’ouverture de liens de fichiers dans les sessions WSL et n’est pas un bac à sable de sécurité ; rouvrez les anciens onglets d’aperçu en échec.

## Mises à jour

La page du plugin lit les tags GitHub de ce dépôt et affiche la version actuelle et la dernière version publiée. **Vérifier à nouveau** relance la vérification. Lorsqu’une version plus récente existe et que DSH indique que cette copie provient du dépôt Git attendu, **Mettre à jour vers vX** apparaît. Le gestionnaire de plugins natif de DSH désactive brièvement le plugin, supprime l’ancienne copie, installe la spécification Git épinglée au commit et restaure la version précédente si l’installation échoue. Un paquet de remplacement peut nécessiter un redémarrage complet de DSH ; suivez l’invite de redémarrage du gestionnaire. Les nouvelles sessions reçoivent la nouvelle révision du preset, tandis que les sessions existantes en mémoire conservent leur révision précédente jusqu’au redémarrage.

Les résultats de vérification sont mis en cache pendant environ une heure. Les erreurs réseau ou de limite de l’API GitHub s’affichent dans le panneau sans affecter les lignes hôtes WSL ni les réglages de stratégie. Pour les copies `.tgz` et Release, téléchargez la nouvelle archive depuis **Releases** et remplacez le bundle via le gestionnaire de plugins DSH. Ne modifiez pas le profil à la main, ne supprimez pas les modules installés et ne déduisez pas le succès d’une version enregistrée ; après la mise à niveau, exécutez `/wsl-environment` et `/wsl-doctor` dans une nouvelle session et confirmez la stratégie souhaitée.

## Attribution

Auteur : shuoli-roy. Le preset WSL Standard, les fournisseurs natifs WSL et cette documentation sont maintenus par l’auteur. DSH et ses paquets client/hôte appartiennent à leurs projets amont respectifs sous leurs propres licences. La classification de l’état de mise à jour et la comparaison de versions sont adaptées de DS Harness Remote 0.7.0 (MIT, Copyright (c) liguobao) ; l’assistant délègue la suppression, l’installation et la restauration au gestionnaire de plugins DSH.
