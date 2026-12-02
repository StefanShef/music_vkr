/** Единые модальные окна в стиле сайта — замена window.confirm / window.prompt. */

/** Окно подтверждения. Enter — подтвердить, Esc / фон / «Отмена» — отказ. */
export function confirmDialog(text: string): Promise<boolean> {
  return new Promise((resolve) => {
    const modal = document.getElementById("confirm-modal") as HTMLElement;
    const textEl = document.getElementById("confirm-text") as HTMLElement;
    const okBtn = document.getElementById("confirm-ok") as HTMLButtonElement;
    const cancelBtn = document.getElementById(
      "confirm-cancel",
    ) as HTMLButtonElement;
    textEl.textContent = text;
    modal.classList.remove("hidden");
    cancelBtn.focus(); // фокус на «Отмена», чтобы Enter случайно не удалил

    const done = (result: boolean): void => {
      modal.classList.add("hidden");
      okBtn.removeEventListener("click", onOk);
      cancelBtn.removeEventListener("click", onCancel);
      modal.removeEventListener("click", onBackdrop);
      document.removeEventListener("keydown", onKey);
      resolve(result);
    };
    const onOk = (): void => done(true);
    const onCancel = (): void => done(false);
    const onBackdrop = (e: MouseEvent): void => {
      if ((e.target as HTMLElement).classList.contains("confirm-backdrop")) {
        done(false);
      }
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") done(false);
      if (e.key === "Enter") done(true);
    };
    okBtn.addEventListener("click", onOk);
    cancelBtn.addEventListener("click", onCancel);
    modal.addEventListener("click", onBackdrop);
    document.addEventListener("keydown", onKey);
  });
}

/** Окно ввода текста. Возвращает строку или null при отмене
    (Esc, фон, «Отмена» либо пустое поле при нажатии ОК). */
export function promptDialog(
  title: string,
  defaultValue = "",
  okLabel = "ОК",
): Promise<string | null> {
  return new Promise((resolve) => {
    const modal = document.getElementById("prompt-modal") as HTMLElement;
    const titleEl = document.getElementById("prompt-title") as HTMLElement;
    const input = document.getElementById("prompt-input") as HTMLInputElement;
    const okBtn = document.getElementById("prompt-ok") as HTMLButtonElement;
    const cancelBtn = document.getElementById(
      "prompt-cancel",
    ) as HTMLButtonElement;
    titleEl.textContent = title;
    okBtn.textContent = okLabel;
    input.value = defaultValue;
    modal.classList.remove("hidden");
    input.focus();
    if (defaultValue) input.select();

    const done = (result: string | null): void => {
      modal.classList.add("hidden");
      okBtn.removeEventListener("click", onOk);
      cancelBtn.removeEventListener("click", onCancel);
      modal.removeEventListener("click", onBackdrop);
      input.removeEventListener("keydown", onInputKey);
      document.removeEventListener("keydown", onKey);
      resolve(result);
    };
    const onOk = (): void => {
      const value = input.value.trim();
      done(value === "" ? null : value);
    };
    const onCancel = (): void => done(null);
    const onBackdrop = (e: MouseEvent): void => {
      if ((e.target as HTMLElement).classList.contains("confirm-backdrop")) {
        done(null);
      }
    };
    const onInputKey = (e: KeyboardEvent): void => {
      if (e.key === "Enter") {
        e.preventDefault();
        onOk();
      }
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") done(null);
    };
    okBtn.addEventListener("click", onOk);
    cancelBtn.addEventListener("click", onCancel);
    modal.addEventListener("click", onBackdrop);
    input.addEventListener("keydown", onInputKey);
    document.addEventListener("keydown", onKey);
  });
}