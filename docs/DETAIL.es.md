# Standard mode (WSL native) — 2.4.0

Autor: shuoli-roy · Repositorio: https://github.com/shuoli-roy/dsh-standard-wsl

Standard mode (WSL native) es un preset de agente opcional `standard-wsl` para DSH en Windows con WSL2. Bash, archivos, búsqueda, Python y Node orientados al modelo se ejecutan dentro de Linux; Windows conserva la interfaz, las conexiones de modelos, las credenciales, las sesiones y la terminal manual. No se ofrece alternativa a las herramientas de Windows, y el paquete no instala credenciales, imágenes de distribución ni entornos de ejecución.

## Instalación

1. Abre **Plugins → Add plugin** en la barra lateral izquierda.
2. Recomendado: instala la dirección Git fijada a un commit completo de 40 caracteres:
   `git+https://github.com/shuoli-roy/dsh-standard-wsl.git#<commit completo de 40 caracteres>`
   Las páginas de versiones del repositorio incluyen la dirección con el SHA completo real.
3. También puedes descargar el `.tgz` desde **Releases** e instalarlo por la misma entrada. Las copias de Git permiten actualizar con un clic desde la página del complemento; las copias `.tgz` y de Release deben actualizarse manualmente.

Requiere Windows con WSL2 y una distribución Linux instalada con usuario predeterminado no root. Después de instalar, inicia una **nueva** sesión y selecciona explícitamente **Standard mode (WSL native)**; el paquete no lo selecciona globalmente ni cambia el preset estándar de Windows. Elige un espacio de trabajo Linux existente mediante `\\wsl.localhost\<distro>\<ruta Linux>` en el selector de espacios de trabajo. Los proyectos de Windows siguen siendo utilizables mediante `/mnt/<drive>/...`, con advertencia de drvfs/9p y menor rendimiento; se recomienda ext4.

Antes de quitar el paquete antiguo `dsh-standard-wsl-roy` (2.3.1), termina el trabajo activo y haz copias de seguridad del perfil y del archivo anterior. No montes ambos paquetes a la vez. Los ids de fila, el id de preset `standard-wsl` y las claves de configuración no cambian, pero los nombres de módulo pasaron de `dsh-standard-wsl-roy/...` a `dsh-standard-wsl/...`. Las sobrescrituras del perfil que mencionan la ruta antigua del módulo deben actualizar el prefijo `name:`; las sobrescrituras por id de fila siguen siendo válidas. Para parches de perfil editados a mano, esto no es una migración automática verificada.

## Ajustes y directiva

Abre **Plugins → Standard mode (WSL native)** en la barra lateral y luego su página Settings. La página del complemento ofrece **WSL policy settings** y el panel de actualización. El editor de directiva modifica la fila `wsl-policy-settings`:

- **defaultMode** — `workspace-write` (predeterminado), `read-only`, `danger-full-access` o el valor sin definir «Use preset default». Tiene la prioridad más baja: una escalada aprobada por llamada prevalece sobre el `sandbox/mode` explícito de la sesión, y este sobre `defaultMode`.
- **windowsWritableRoots** — directorios escribibles adicionales, una ruta absoluta por línea, como un directorio `node_modules` revisado del perfil de Windows o un directorio Linux `/home/...`. Vacío significa ninguno. Las rutas se validan dentro de la distribución; los alias de enlaces simbólicos, rutas inexistentes, entradas mal formadas y raíces de sistema o temporales protegidas se rechazan. Las escrituras fuera del espacio de trabajo, `/tmp` y las raíces concedidas se deniegan y no se reintentan con permisos más amplios.

La página Settings muestra los valores efectivos y si proceden de una sobrescritura del usuario o del valor predeterminado del preset; informa de implementaciones de solo lectura, escrituras rechazadas y conflictos de revisión. Una sesión que selecciona explícitamente `danger-full-access` no está confinada y el preset no la restringe; en su lugar, el informe de inicio advierte. `DSH_WSL_DEFAULT_MODE` y `DSH_WSL_WRITABLE_ROOTS` son respaldos del entorno de lanzamiento cuando la fila deja los campos sin definir. Editar un parche de perfil sustituye todo el objeto de configuración, así que conserva ambos campos si eliges esa vía.

## Funciones y límites

- Bash, herramientas de archivos, búsqueda nativa de WSL, Python, Node y sondas de dependencias se ejecutan dentro de la distribución WSL2 seleccionada. El `dsh-tool-bash` estándar funciona sobre la interfaz de shell de WSL; la búsqueda sigue siendo nativa de WSL porque la fila de búsqueda estándar lanza `rg.exe` de Windows.
- Windows conserva la interfaz, las conexiones de modelos, las credenciales, las sesiones y la **terminal gráfica manual**. La terminal de la barra lateral sigue siendo la terminal estándar de Windows; usa `wsl.exe` tú mismo para una shell Linux interactiva. `document_render`, `document_convert` y `document_recalculate` no están disponibles intencionalmente porque la herramienta Office del host ejecuta LibreOffice de Windows; `load_workspace_dependencies` devuelve el Python y los paquetes Office de la distribución.
- Comandos: `/wsl-environment` informa del entorno de inicio, `/wsl-path <path>` convierte grafías Linux y Windows/UNC, y `/wsl-doctor` ofrece diagnósticos de solo lectura. `--probe` es una prueba de escritura desechable explícita y de una sola vez que limpia y notifica fallos. La instalación de herramientas es manual: el paquete nunca ejecuta sudo, instala paquetes del sistema ni descarga entornos de ejecución. Si falta `bubblewrap`, el confinamiento falla cerrado.
- Seguridad: nunca se redirigen silenciosamente los directorios seleccionados; el espacio de trabajo original sigue siendo la raíz de permisos tras `cd`; las escrituras de archivos conservan comprobaciones de realpath, versión y publicación atómica; el Bash confinado enmascara la interoperabilidad con Windows. No se modifican servicios host, rutas de modelos ni credenciales no relacionados.
- Para enlaces de archivos abiertos en Windows: las sesiones WSL pueden usar el interruptor **WSL file links** de DSH UI Enhancement (solo Windows Desktop, activado por defecto, Ubuntu por defecto). Solo asigna la vista previa/apertura de enlaces de archivo en sesiones WSL y no es una caja de seguridad; vuelve a abrir las pestañas de vista previa antiguas que fallaron.

## Actualizaciones

La página del complemento lee las etiquetas de GitHub de este repositorio y muestra la versión actual y la última versión publicada. **Volver a comprobar** actualiza la comprobación. Si existe una versión más reciente y DSH indica que esta copia procede del repositorio Git esperado, aparece **Actualizar a vX**. El gestor de complementos nativo de DSH desactiva brevemente el complemento, quita la copia anterior, instala la especificación Git fijada al commit y restaura la versión anterior si falla la instalación. Un paquete de reemplazo puede requerir un reinicio completo de DSH; sigue el aviso de reinicio del gestor. Las sesiones nuevas reciben la nueva revisión del preset, mientras que las sesiones existentes en memoria conservan la revisión anterior hasta el reinicio.

Los resultados de la comprobación se guardan en caché durante aproximadamente una hora. Los errores de red o del límite de la API de GitHub aparecen en el panel sin afectar a las filas de host de WSL ni a los ajustes de directiva. En copias `.tgz` y de Release, descarga el nuevo archivo desde **Releases** y sustituye el paquete mediante el gestor de complementos de DSH. No edites el perfil a mano, no elimines módulos instalados ni deduzcas éxito solo de una versión guardada; tras actualizar, ejecuta `/wsl-environment` y `/wsl-doctor` en una sesión nueva y confirma la directiva deseada.

## Atribución

Autor: shuoli-roy. El preset WSL Standard, los proveedores nativos de WSL y esta documentación los mantiene el autor. DSH y sus paquetes de cliente/host pertenecen a sus respectivos proyectos upstream bajo sus propias licencias. La clasificación del estado de actualización y la comparación de versiones se adaptaron de DS Harness Remote 0.7.0 (MIT, Copyright (c) liguobao); el asistente delega la eliminación, la instalación y la restauración en el gestor de complementos de DSH.
