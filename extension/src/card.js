// Cartão flutuante usado nas páginas de reunião e no gravador.
// Vive num shadow DOM para não herdar nem alterar os estilos da página, e é
// construído sem innerHTML porque há páginas que o bloqueiam.

const CARD_CSS = `
  :host { all: initial; }
  .card {
    position: fixed; right: 20px; z-index: 2147483647; box-sizing: border-box;
    width: min(340px, calc(100vw - 40px)); padding: 16px 18px;
    font: 14px/1.45 "Segoe UI", system-ui, sans-serif; color: #f4f4f6;
    background: #1d1e24; border: 1px solid #3a3c46; border-radius: 12px;
    box-shadow: 0 10px 32px rgb(0 0 0 / .4);
  }
  .card.bottom { bottom: 96px; }
  .card.top { top: 140px; }
  h2 { display: flex; align-items: center; gap: 8px; margin: 0 0 6px; font-size: 15px; font-weight: 600; }
  h2::before { content: ""; flex: none; width: 10px; height: 10px; border-radius: 50%; background: #f0483e; }
  p { margin: 0 0 6px; color: #cfd0d8; overflow-wrap: anywhere; }
  ol { margin: 0 0 6px; padding-left: 20px; color: #cfd0d8; overflow-wrap: anywhere; }
  li { margin-bottom: 6px; }
  label { display: flex; align-items: flex-start; gap: 8px; margin-top: 10px; cursor: pointer; }
  input { flex: none; width: 16px; height: 16px; margin: 2px 0 0; accent-color: #d2342b; color-scheme: dark; }
  .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
  button {
    font: inherit; font-weight: 600; cursor: pointer; padding: 7px 14px;
    color: #f4f4f6; background: transparent; border: 1px solid #5a5d6b; border-radius: 8px;
  }
  button:hover { background: #2b2d36; }
  button.primary { background: #d2342b; border-color: #d2342b; color: #fff; }
  button.primary:hover { background: #b82a22; }
  button:disabled, button.primary:disabled {
    color: #a9abb8; background: #2b2d36; border-color: #3a3c46; cursor: not-allowed;
  }
  button.link {
    flex-basis: 100%; padding: 2px 0; border: 0; text-align: left;
    font-weight: 400; color: #a9abb8; text-decoration: underline;
  }
  button.link:hover { background: transparent; color: #f4f4f6; }
  :focus-visible { outline: 2px solid #8ab4ff; outline-offset: 2px; }
`;

// position: 'top' | 'bottom', sempre encostado à direita.
function createCard(position) {
  let host = null;
  let timer = null;

  function hide() {
    clearTimeout(timer);
    host?.remove();
    host = null;
  }

  // actions: [{ label, kind?: 'primary' | 'link', onClick? }]. Qualquer ação fecha o cartão.
  // confirm: texto de uma caixa que tem de ser marcada para a ação 'primary' ficar ativa.
  function show({
    title,
    text = [],
    steps = [],
    confirm = "",
    actions = [],
    hideAfter = 0,
  }) {
    hide();
    host = document.createElement("grava-ja-card");
    const root = host.attachShadow({ mode: "open" });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CARD_CSS);
    root.adoptedStyleSheets = [sheet];

    const add = (parent, tag, content, className) => {
      const el = document.createElement(tag);
      if (content) el.textContent = content;
      if (className) el.className = className;
      parent.append(el);
      return el;
    };

    const card = add(root, "section", "", `card ${position}`);
    card.setAttribute("role", "status");
    add(card, "h2", title);
    if (steps.length) {
      const list = add(card, "ol");
      steps.forEach((step) => add(list, "li", step));
    }
    text.forEach((line) => add(card, "p", line));
    let box = null;
    if (confirm) {
      const label = add(card, "label");
      box = add(label, "input");
      box.type = "checkbox";
      label.append(confirm);
      // Quem marcou a caixa está a usar o cartão: já não se fecha sozinho.
      box.addEventListener("change", () => clearTimeout(timer));
    }
    if (actions.length) {
      const row = add(card, "div", "", "actions");
      for (const { label, kind, onClick } of actions) {
        const button = add(row, "button", label, kind);
        button.addEventListener("click", () => {
          hide();
          onClick?.();
        });
        if (box && kind === "primary") {
          button.disabled = true;
          box.addEventListener("change", () => {
            button.disabled = !box.checked;
          });
        }
      }
    }

    document.documentElement.append(host);
    if (hideAfter) timer = setTimeout(hide, hideAfter);
  }

  return { show, hide };
}
