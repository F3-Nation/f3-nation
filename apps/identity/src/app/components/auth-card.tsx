import Image from "next/image";

export const inputClass =
  "w-full rounded-md border bg-background px-4 py-3 text-base outline-hidden focus:ring-2 focus:ring-ring";
export const primaryButtonClass =
  "w-full rounded-md bg-primary px-4 py-3 text-base font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50";
export const secondaryButtonClass =
  "w-full rounded-md border px-4 py-3 text-base font-medium transition-colors hover:bg-accent disabled:opacity-50";

/** The centered card with the F3 logo that every provider page uses. */
export function AuthCard({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center p-4">
      <div className="w-full max-w-lg space-y-8 rounded-lg border bg-card p-10 shadow-xs">
        <div className="flex flex-col items-center space-y-4 text-center">
          <Image
            src="/f3nation.svg"
            alt="F3 Nation Logo"
            width={96}
            height={96}
            preload
          />
          <h1 className="text-3xl font-bold">{title}</h1>
          {subtitle && (
            <p className="text-base text-muted-foreground">{subtitle}</p>
          )}
        </div>
        {children}
      </div>
    </div>
  );
}
