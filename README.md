# Grava Já

Extensão para Chrome e Edge que sugere gravar as reuniões do Google Meet, Microsoft Teams e Zoom com o [gravador de ecrã gratuito do Jupitrr](https://jupitrr.com/tools/screen-recorder).

## Instalar

1. Abre `chrome://extensions` (ou `edge://extensions`) e liga o **Modo de programador**.
2. Escolhe **Carregar sem compactação** e seleciona a pasta `extension`.
3. Se já tinhas uma reunião aberta, recarrega essa página.

## Como funciona

1. Quando entras numa reunião no browser, aparece um cartão a perguntar se a queres gravar.
2. **Gravar** abre o Jupitrr ao lado da reunião, com os passos a seguir. Tens de carregar em **Enable screen** e escolher o separador da reunião, porque o browser não deixa uma extensão fazer essa escolha.
3. A gravação arranca sozinha a seguir, e o ícone da extensão mostra **REC**.
4. Quando sais da reunião, o gravador passa para a frente. Carrega em **Stop** e depois em **Download**.

Para reuniões na aplicação do Teams ou do Zoom não há sugestão automática: abre o gravador pelo ícone da extensão. É também aí que se liga ou desliga a sugestão em cada plataforma.

## A ter em conta

- **Avisa os participantes** antes de gravar.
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
