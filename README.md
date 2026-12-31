# Grava Já

Extensão para Chrome e Edge que sugere gravar as reuniões do Google Meet, Microsoft Teams e Zoom. A gravação é feita pela própria extensão e fica só no teu computador.

## Instalar

1. Abre `chrome://extensions` (ou `edge://extensions`) e liga o **Modo de programador**.
2. Escolhe **Carregar sem compactação** e seleciona a pasta `extension`.
3. Se já tinhas uma reunião aberta, recarrega essa página.

## Como funciona

1. Quando entras numa reunião no browser, aparece um cartão a perguntar se a queres gravar.
2. Pede autorização a todos os participantes e marca a caixa a confirmar que concordaram. Só então o botão **Gravar** fica ativo.
3. **Gravar** abre o gravador num separador ao lado da reunião. Carrega em **Escolher e gravar** e escolhe o separador da reunião na janela do browser.
4. Na primeira vez, o browser pede acesso ao microfone. Depois disso voltas à reunião, e o ícone da extensão mostra **REC**.
5. Quando sais da reunião e deixa de haver som, a gravação para ao fim de 15 segundos e é guardada na pasta de transferências. Também podes carregar em **Parar e guardar** a qualquer momento.

Para reuniões na aplicação do Teams ou do Zoom não há sugestão automática: abre o gravador pelo ícone da extensão. É também aí que se liga ou desliga a sugestão em cada plataforma.

## Aviso legal

**Grava apenas com o acordo prévio de todos os participantes.** Esta extensão não serve para gravar às escondidas.

- **Em Portugal, gravar sem consentimento é crime**, mesmo que participes na conversa ([artigo 199.º do Código Penal](https://www.pgdlisboa.pt/leis/lei_mostra_articulado.php?artigo_id=109A0199&nid=109&tabela=leis)). Usar ou partilhar a gravação também exige consentimento. Noutros países as regras podem ser diferentes.
- **Não contes com um aviso automático.** A gravação é feita fora da plataforma da reunião, por isso tens de ser tu a informar os outros, incluindo quem entrar a meio.
- **Reuniões de trabalho têm regras próprias.** A Comissão Nacional de Proteção de Dados não admite, em princípio, que o empregador grave [teleconferências com os trabalhadores](https://www.cnpd.pt/media/zkhkxlpx/orientacoes_controlo_a_distancia_em_regime_de_teletrabalho.pdf).
- **A responsabilidade é de quem grava.** A caixa de confirmação é um lembrete. Não fica registada e não serve de prova do consentimento.

O Grava Já é um projeto independente, sem ligação à Google, à Microsoft ou ao Zoom. Esta informação é geral e não substitui o parecer de um advogado.

## A ter em conta

- **Cada consentimento vale para uma reunião.** Se abrires outra no mesmo separador, a gravação para, é guardada, e a extensão volta a perguntar. O Teams não indica no endereço que reunião é, por isso para também se saíres e voltares a entrar na mesma.
- **Liga a partilha do áudio** ao escolher o separador. Sem ela só fica gravado o teu microfone, e o gravador avisa-te antes de começar.
- **O teu microfone é gravado mesmo em mudo na reunião.** Para o evitar, desliga-o no separador do gravador, antes ou durante a gravação.
- **Não feches o separador do gravador** enquanto estiver a gravar. O browser pede confirmação se tentares.
- **Se o browser falhar a meio ou o ficheiro não chegar a ser guardado**, abre o ícone da extensão e escolhe **Recuperar gravação interrompida**. Numa falha do browser perdem-se só os últimos segundos.
- **Reuniões longas geram ficheiros grandes.** O vídeo é gravado a 1080p e 2,5 Mbps, o que pode chegar a cerca de 1,2 GB por hora. Para a guardar é preciso ter livre cerca do dobro desse espaço, porque a cópia de segurança só é apagada no fim.
- **O som pode ficar desacertado da imagem**, até cerca de 0,4 s, se o computador estiver muito ocupado quando a gravação começa. Fecha antes os programas pesados.
- **O ficheiro é MP4** no Chrome 126 ou mais recente, e WebM nas versões anteriores.

## Permissões

| Permissão          | Para quê                                                                       |
| ------------------ | ------------------------------------------------------------------------------ |
| `storage`          | Guardar as tuas preferências e saber que separador grava cada reunião          |
| `downloads`        | Confirmar que o ficheiro ficou no disco antes de apagar a cópia de segurança   |
| `unlimitedStorage` | Impedir que o browser apague a cópia de segurança quando falta espaço no disco |

## Código

| Ficheiro                      | Função                                                        |
| ----------------------------- | ------------------------------------------------------------- |
| `extension/src/platforms.js`  | Plataformas suportadas e como detetar uma chamada em cada uma |
| `extension/src/meeting.js`    | Corre na reunião: sugere gravar e deteta a saída              |
| `extension/recorder/`         | Página que grava a reunião e guarda o ficheiro                |
| `extension/src/recordings.js` | Cópia da gravação no disco, para a recuperar após uma falha   |
| `extension/src/background.js` | Liga cada reunião ao respetivo gravador                       |
| `extension/src/card.js`       | Cartão mostrado nas páginas de reunião                        |
| `extension/popup/`            | Janela do ícone da extensão                                   |

A deteção das reuniões depende de elementos das páginas de cada plataforma. Se a extensão deixar de sugerir numa delas, corrige o seletor em `platforms.js`.

## Testar

```
node test/e2e.mjs
```

Precisa de Node 22 e do Chrome, e demora cerca de dois minutos. As gravações são reais, com um microfone simulado. As reuniões são páginas simuladas, por isso a deteção em chamadas reais tem de ser confirmada à mão.

## Licença

[MIT](LICENSE)
