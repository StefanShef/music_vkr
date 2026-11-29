import { navBus } from "../../../shared/lib/nav";
import { login, register } from "../model";
import { loadLikedIds } from "../../like-track/model";
import { loadDownloadedIds } from "../../download-track/model";

/** Модалка входа/регистрации. Инициализируется один раз в app/main.ts. */

type Mode = "login" | "register";

const modal = document.getElementById("auth-modal") as HTMLElement;
const form = document.getElementById("auth-form") as HTMLFormElement;
const titleEl = document.getElementById("auth-title") as HTMLElement;
const errorEl = document.getElementById("auth-error") as HTMLElement;
const nameInput = document.getElementById("auth-name") as HTMLInputElement;
const emailInput = document.getElementById("auth-email") as HTMLInputElement;
const passwordInput = document.getElementById(
  "auth-password",
) as HTMLInputElement;
const submitBtn = document.getElementById("auth-submit") as HTMLButtonElement;
const switchBtn = document.getElementById("auth-switch") as HTMLButtonElement;
const closeBtn = document.getElementById("auth-close") as HTMLButtonElement;

let mode: Mode = "login";
let onSuccess: (() => void | Promise<void>) | null = null;

export function openAuthModal(
  nextMode: Mode,
  after?: () => void | Promise<void>,
): void {
  mode = nextMode;
  onSuccess = after ?? null;
  form.reset();
  errorEl.classList.add("hidden");
  const isLogin = mode === "login";
  titleEl.textContent = isLogin ? "Вход" : "Регистрация";
  submitBtn.textContent = isLogin ? "Войти" : "Зарегистрироваться";
  switchBtn.textContent = isLogin
    ? "Нет аккаунта? Зарегистрироваться"
    : "Уже есть аккаунт? Войти";
  nameInput.classList.toggle("hidden", isLogin);
  nameInput.required = !isLogin;
  modal.classList.remove("hidden");
  emailInput.focus();
}

export function closeAuthModal(): void {
  modal.classList.add("hidden");
}

export function initAuthModal(): void {
  switchBtn.addEventListener("click", () =>
    openAuthModal(mode === "login" ? "register" : "login"),
  );
  closeBtn.addEventListener("click", closeAuthModal);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) closeAuthModal();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    errorEl.classList.add("hidden");
    submitBtn.disabled = true;
    try {
      const email = emailInput.value.trim();
      const password = passwordInput.value;
      if (mode === "register") {
        await register(email, password, nameInput.value.trim());
      } else {
        await login(email, password);
      }
      closeAuthModal();
      await Promise.all([loadLikedIds(), loadDownloadedIds()]);
      navBus.emit("recs:reload", undefined);
      if (onSuccess) await onSuccess();
    } catch (err) {
      errorEl.textContent = err instanceof Error ? err.message : String(err);
      errorEl.classList.remove("hidden");
    } finally {
      submitBtn.disabled = false;
    }
  });

  // Любой слой может попросить авторизацию — открываем модалку.
  navBus.on("auth:required", () => openAuthModal("login"));
}
