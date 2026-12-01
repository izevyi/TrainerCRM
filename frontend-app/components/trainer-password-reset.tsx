"use client";

import Link from "next/link";
import { type FormEvent, useEffect, useRef, useState } from "react";

type Status = "ready" | "requested" | "completed";

const errorMessages: Record<string, string> = {
  INVALID_TOKEN: "Ссылка истекла или уже использована. Запросите новую.",
  PASSWORD_INVALID: "Введите пароль длиной от 15 символов.",
  PASSWORD_WEAK: "Этот пароль часто используется или встречается в утечках. Выберите другой.",
  INVALID_REQUEST: "Проверьте введённые данные и попробуйте снова.",
};

export function TrainerPasswordReset() {
  const initialized = useRef(false);
  const submitting = useRef(false);
  const [token, setToken] = useState<string | null | undefined>();
  const [status, setStatus] = useState<Status>("ready");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;
    const url = new URL(window.location.href);
    const value = new URLSearchParams(url.hash.slice(1)).get("token");
    if (value !== null) {
      window.history.replaceState(window.history.state, "", url.pathname + url.search);
    }
    // Read the browser-only fragment once, after hydration.
    setToken(value);
  }, []);

  const completing = typeof token === "string";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const password = String(fields.get("password") ?? "");
    if (completing && password !== fields.get("confirmation")) {
      setError("Пароли должны совпадать.");
      return;
    }

    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      const endpoint = completing ? "reset-password" : "request-password-reset";
      const body = completing ? { token, password } : { email: String(fields.get("email") ?? "").trim() };
      const response = await fetch("/api/auth/" + endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
      });
      if (response.status === (completing ? 204 : 202)) {
        form.reset();
        setToken(null);
        setStatus(completing ? "completed" : "requested");
      } else {
        const result = await response.json() as { error?: string };
        const message = errorMessages[result.error ?? ""];
        if (result.error === "INVALID_TOKEN") {
          form.reset();
          setToken(null);
        }
        setError(message || "Сервис сейчас недоступен. Попробуйте позже.");
      }
    } catch {
      setError("Не удалось связаться с сервером. Попробуйте снова.");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-card" aria-labelledby="password-reset-heading">
        <h1 id="password-reset-heading">{completing ? "Новый пароль" : "Восстановление пароля"}</h1>
        {token === undefined && <p role="status">Открываем форму…</p>}
        {status === "requested" && <p className="auth-intro" role="status">
          Если на этот адрес зарегистрирован аккаунт, мы отправим ссылку для восстановления.
          Проверьте входящие и папку «Спам».
        </p>}
        {status === "completed" && <p className="auth-intro" role="status">
          Пароль изменён. Войдите с новым паролем.
        </p>}
        {token !== undefined && status === "ready" && (
          <form className="auth-form" onSubmit={submit}>
            {completing ? (
              <>
                <div>
                  <label htmlFor="reset-password">Новый пароль</label>
                  <input id="reset-password" name="password" type="password" required minLength={15}
                    maxLength={1024} autoComplete="new-password" disabled={busy} />
                </div>
                <div>
                  <label htmlFor="reset-confirmation">Повторите пароль</label>
                  <input id="reset-confirmation" name="confirmation" type="password" required
                    maxLength={1024} autoComplete="new-password" disabled={busy} />
                </div>
              </>
            ) : (
              <div>
                <label htmlFor="reset-email">Электронная почта</label>
                <input id="reset-email" name="email" type="email" required maxLength={254}
                  autoComplete="email" disabled={busy} />
              </div>
            )}
            {error && <p className="auth-form-error" role="alert">{error}</p>}
            <button type="submit" disabled={busy}>
              {busy ? "Подождите…" : completing ? "Изменить пароль" : "Отправить ссылку"}
            </button>
          </form>
        )}
        <Link href="/" className="mt-4 inline-block text-sm underline">Вернуться ко входу</Link>
      </section>
    </main>
  );
}
