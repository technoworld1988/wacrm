"use client";

import * as React from "react";
import { Eye, EyeOff } from "lucide-react";
import { useTranslations } from "next-intl";

import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/**
 * Password box with an eye button that shows or hides what was typed.
 * Always starts hidden, and hides again when its form is submitted so
 * the password is not left readable on screen and the browser still
 * treats the field as a password when offering to save it.
 */
function PasswordInput({
  className,
  disabled,
  ...props
}: Omit<React.ComponentProps<typeof Input>, "type">) {
  const t = useTranslations("PasswordInput");
  const [visible, setVisible] = React.useState(false);
  const wrapperRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const form = wrapperRef.current?.closest("form");
    if (!form) return;
    const hide = () => setVisible(false);
    form.addEventListener("submit", hide);
    return () => form.removeEventListener("submit", hide);
  }, []);

  const Icon = visible ? EyeOff : Eye;

  return (
    <div ref={wrapperRef} className="relative">
      <Input
        {...props}
        type={visible ? "text" : "password"}
        disabled={disabled}
        // Once shown it is a plain text box: keep phones and spell
        // checkers from changing the password or sending it anywhere.
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        // Edge draws its own eye; hide it so there is only one.
        className={cn("pr-10 [&::-ms-reveal]:hidden", className)}
      />
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        disabled={disabled}
        aria-label={visible ? t("hide") : t("show")}
        title={visible ? t("hide") : t("show")}
        className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-lg text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
      >
        <Icon className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
}

export { PasswordInput };
