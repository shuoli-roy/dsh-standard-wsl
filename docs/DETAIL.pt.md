# Standard mode (WSL native) — 2.4.0

Autor: shuoli-roy · Repositório: https://github.com/shuoli-roy/dsh-standard-wsl

Standard mode (WSL native) é um preset de agente opcional `standard-wsl` para o DSH no Windows com WSL2. Bash, arquivos, pesquisa, Python e Node voltados ao modelo são executados dentro do Linux; o Windows mantém a interface, as conexões de modelos, as credenciais, as sessões e o terminal manual. Não há fallback para ferramentas do Windows, e o pacote não instala credenciais, imagens de distribuição nem runtimes.

## Instalação

1. Abra **Plugins → Add plugin** na barra lateral esquerda.
2. Recomendado: instale o endereço Git fixado em um commit completo de 40 caracteres:
   `git+https://github.com/shuoli-roy/dsh-standard-wsl.git#<commit completo de 40 caracteres>`
   As páginas de versões do repositório trazem o endereço com o SHA completo real.
3. Você também pode baixar o `.tgz` em **Releases** e instalá-lo pela mesma entrada. Cópias instaladas por Git permitem atualização com um clique na página do plug-in; cópias `.tgz` e de Release precisam ser atualizadas manualmente.

Requer Windows com WSL2 e uma distribuição Linux instalada com usuário padrão não root. Após instalar, inicie uma **nova** sessão e selecione explicitamente **Standard mode (WSL native)**; o pacote não o seleciona globalmente nem altera o preset padrão do Windows. Escolha um workspace Linux existente via `\\wsl.localhost\<distro>\<caminho Linux>` no seletor de workspaces. Projetos do Windows continuam utilizáveis via `/mnt/<drive>/...`, com aviso de drvfs/9p e desempenho menor; recomenda-se ext4.

Antes de remover o pacote antigo `dsh-standard-wsl-roy` (2.3.1), conclua o trabalho ativo e faça backup do perfil e do arquivo anterior. Não monte os dois pacotes ao mesmo tempo. Os ids de linha, o id de preset `standard-wsl` e as chaves de configuração permanecem iguais, mas os nomes de módulo mudaram de `dsh-standard-wsl-roy/...` para `dsh-standard-wsl/...`. Substituições no perfil que citam o caminho antigo do módulo devem atualizar o prefixo `name:`; substituições por id de linha continuam válidas. Para patches de perfil editados manualmente, isso não é uma migração automática verificada.

## Configurações e política

Abra **Plugins → Standard mode (WSL native)** na barra lateral e depois sua página Settings. A página do plug-in oferece **WSL policy settings** e o painel de atualização. O editor de política altera a linha `wsl-policy-settings`:

- **defaultMode** — `workspace-write` (padrão), `read-only`, `danger-full-access` ou o valor não definido "Use preset default". Tem a menor precedência: uma escalação aprovada por chamada prevalece sobre o `sandbox/mode` explícito da sessão, que prevalece sobre `defaultMode`.
- **windowsWritableRoots** — diretórios graváveis adicionais, um caminho absoluto por linha, como um diretório `node_modules` revisado do perfil do Windows ou um diretório Linux `/home/...`. Vazio significa nenhum. Os caminhos são validados dentro da distribuição; aliases de link simbólico, caminhos ausentes, entradas malformadas e raízes de sistema ou temporárias protegidas são rejeitados. Escritas fora do workspace, de `/tmp` e das raízes concedidas são negadas e não são tentadas novamente com permissões mais amplas.

A página Settings mostra os valores efetivos e se vêm de uma substituição do usuário ou do padrão do preset; ela informa implantações somente leitura, escritas rejeitadas e conflitos de revisão. Uma sessão que seleciona explicitamente `danger-full-access` não fica confinada e não é restringida pelo preset; em vez disso, o relatório de inicialização avisa. `DSH_WSL_DEFAULT_MODE` e `DSH_WSL_WRITABLE_ROOTS` são fallbacks do ambiente de inicialização quando a linha deixa os campos indefinidos. Editar um patch de perfil substitui todo o objeto de configuração; mantenha os dois campos se escolher esse caminho.

## Recursos e limites

- Bash, ferramentas de arquivos, pesquisa nativa do WSL, Python, Node e sondagens de dependências executam dentro da distribuição WSL2 selecionada. O `dsh-tool-bash` padrão funciona pela interface de shell do WSL; a pesquisa continua nativa do WSL porque a linha de pesquisa padrão inicia o `rg.exe` do Windows.
- O Windows mantém a interface, as conexões de modelos, as credenciais, as sessões e o **terminal gráfico manual**. O terminal da barra lateral continua sendo o terminal padrão do Windows; use `wsl.exe` você mesmo para obter um shell Linux interativo. `document_render`, `document_convert` e `document_recalculate` estão intencionalmente indisponíveis porque a ferramenta Office do host executa o LibreOffice do Windows; `load_workspace_dependencies` retorna o Python e os pacotes Office da distribuição.
- Comandos: `/wsl-environment` informa o ambiente de inicialização, `/wsl-path <path>` converte grafias Linux e Windows/UNC, e `/wsl-doctor` fornece diagnósticos somente leitura. `--probe` é um teste de escrita descartável explícito e único que limpa e relata falhas. A instalação da cadeia de ferramentas é manual: o pacote nunca executa sudo, instala pacotes do sistema ou baixa runtimes. Sem `bubblewrap`, o confinamento falha fechado.
- Segurança: diretórios selecionados nunca são redirecionados silenciosamente; o workspace original permanece a raiz de permissão após `cd`; escritas de arquivos mantêm verificações de realpath, versão e publicação atômica; o Bash confinado mascara a interoperabilidade com o Windows. Nenhum serviço de host, rota de modelo ou credencial não relacionada é modificado.
- Para links de arquivos abertos no Windows: sessões WSL podem usar o interruptor **WSL file links** do DSH UI Enhancement (somente Windows Desktop, ativado por padrão, Ubuntu padrão). Ele mapeia apenas a visualização/abertura de links de arquivo em sessões WSL e não é uma caixa de segurança; reabra abas de visualização antigas que falharam.

## Atualizações

A página do plug-in lê as tags do GitHub deste repositório e mostra a versão atual e a última versão publicada. **Verificar novamente** atualiza a verificação. Quando há uma versão mais recente e o DSH informa que esta cópia veio do repositório Git esperado, aparece **Atualizar para vX**. O gerenciador de plug-ins nativo do DSH desativa brevemente o plug-in, remove a cópia antiga, instala a especificação Git fixada no commit e restaura a versão anterior se a instalação falhar. Um pacote de substituição pode exigir uma reinicialização completa do DSH; siga o aviso de reinício do gerenciador. Novas sessões recebem a nova revisão do preset, enquanto sessões existentes em memória mantêm a revisão anterior até reiniciar.

Os resultados da verificação ficam em cache por cerca de uma hora. Erros de rede ou do limite da API do GitHub aparecem no painel sem afetar as linhas de host do WSL nem as configurações de política. Em cópias `.tgz` e de Release, baixe o novo arquivo em **Releases** e substitua o pacote pelo gerenciador de plug-ins do DSH. Não edite o perfil manualmente, não exclua módulos instalados e não deduza sucesso apenas de uma versão salva; após atualizar, execute `/wsl-environment` e `/wsl-doctor` em uma nova sessão e confirme a política desejada.

## Créditos

Autor: shuoli-roy. O preset WSL Standard, os provedores nativos do WSL e esta documentação são mantidos pelo autor. O DSH e seus pacotes de cliente/host pertencem aos respectivos projetos upstream sob suas próprias licenças. A classificação do estado de atualização e a comparação de versões foram adaptadas do DS Harness Remote 0.7.0 (MIT, Copyright (c) liguobao); o assistente delega remoção, instalação e restauração ao gerenciador de plug-ins do DSH.
