import type { Metadata } from "next";
import { TrainerPasswordReset } from "../../components/trainer-password-reset";

export const metadata: Metadata = {
  title: "Восстановление пароля | TrainerCRM",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default function ResetPasswordPage() {
  return <TrainerPasswordReset />;
}
