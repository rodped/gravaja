# Grava Já

Extensão para Chrome e Edge que sugere gravar as reuniões do Google Meet, Microsoft Teams e Zoom com o [gravador de ecrã gratuito do Jupitrr](https://jupitrr.com/tools/screen-recorder).

## Instalar

1. Abre `chrome://extensions` (ou `edge://extensions`) e liga o **Modo de programador**.
2. Escolhe **Carregar sem compactação** e seleciona a pasta `extension`.
3. Se já tinhas uma reunião aberta, recarrega essa página.

## Como funciona

1. Quando entras numa reunião no browser, aparece um cartão a perguntar se a queres gravar.
2. Pede autorização a todos os participantes e marca a caixa a confirmar que concordaram. Só então o botão **Gravar** fica ativo.
3. **Gravar** abre o Jupitrr ao lado da reunião, com os passos a seguir. Tens de carregar em **Enable screen** e escolher o separador da reunião, porque o browser não deixa uma extensão fazer essa escolha.
4. A gravação arranca sozinha a seguir, e o ícone da extensão mostra **REC**.
5. Quando sais da reunião, o gravador passa para a frente. Carrega em **Stop** e depois em **Download**.

Para reuniões na aplicação do Teams ou do Zoom não há sugestão automática: abre o gravador pelo ícone da extensão. É também aí que se liga ou desliga a sugestão em cada plataforma.

## Aviso legal

**Grava apenas com o acordo prévio de todos os participantes.** Esta extensão não serve para gravar às escondidas.

- **Em Portugal, gravar sem consentimento é crime**, mesmo que participes na conversa ([artigo 199.º do Código Penal](https://www.pgdlisboa.pt/leis/lei_mostra_articulado.php?artigo_id=109A0199&nid=109&tabela=leis)). Usar ou partilhar a gravação também exige consentimento. Noutros países as regras podem ser diferentes.
- **Não contes com um aviso automático.** A gravação é feita fora da plataforma da reunião, por isso tens de ser tu a informar os outros, incluindo quem entrar a meio.
- **Reuniões de trabalho têm regras próprias.** A Comissão Nacional de Proteção de Dados não admite, em princípio, que o empregador grave [teleconferências com os trabalhadores](https://www.cnpd.pt/media/zkhkxlpx/orientacoes_controlo_a_distancia_em_regime_de_teletrabalho.pdf).
- **A responsabilidade é de quem grava.** A caixa de confirmação é um lembrete. Não fica registada e não serve de prova do consentimento.

O Grava Já é um projeto independente, sem ligação ao Jupitrr, à Google, à Microsoft ou ao Zoom. O uso do gravador está sujeito aos [termos do Jupitrr](https://jupitrr.com/terms). Esta informação é geral e não substitui o parecer de um advogado.

## A ter em conta

- **Liga a partilha do áudio** ao escolher o separador. Sem ela só fica gravado o teu microfone.
- **O teu microfone é gravado mesmo em mudo na reunião.** Para o evitar, desliga-o no Jupitrr antes de começar.
- **A gravação só existe no separador do Jupitrr até fazeres Download.** O browser pede confirmação se o tentares fechar antes disso.
- **Reuniões longas geram ficheiros grandes.** O Jupitrr grava a 8 Mbps, o que pode chegar a cerca de 3,6 GB por hora. O site não impõe limite de tempo, mas recomenda gravações com menos de dez minutos.

## Código

| Ficheiro                      | Função                                                        |
| ----------------------------- | ------------------------------------------------------------- |
| `extension/src/platforms.js`  | Plataformas suportadas e como detetar uma chamada em cada uma |
| `extension/src/meeting.js`    | Corre na reunião: sugere gravar e deteta a saída              |
| `extension/src/recorder.js`   | Corre no Jupitrr: guia, arranca e acompanha a gravação        |
| `extension/src/background.js` | Liga cada reunião ao respetivo gravador                       |
| `extension/src/card.js`       | Cartão mostrado nas páginas                                   |
| `extension/popup/`            | Janela do ícone da extensão                                   |

A extensão depende de elementos de páginas de terceiros. Se deixar de sugerir numa plataforma, corrige o seletor em `platforms.js`. Se deixar de acompanhar a gravação, revê os nomes dos botões em `recorder.js`.

## Testar

```
node test/e2e.mjs
```

Precisa de Node 22, do Chrome e de internet, e demora cerca de 35 segundos. O gravador usado é o verdadeiro site do Jupitrr. As reuniões são páginas simuladas, por isso a deteção em chamadas reais tem de ser confirmada à mão.

## Licença

[MIT](LICENSE)
