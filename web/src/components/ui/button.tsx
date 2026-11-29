// shadcn/ui button, restyled to the instrument panel: square, hairline, no shadow, no glow.
import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap font-mono text-[11px] font-semibold uppercase tracking-[0.1em] transition-colors cursor-pointer disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-ink focus-visible:outline-offset-2",
  {
    variants: {
      variant: {
        default: "bg-ink text-paper hover:bg-ink-2",
        needs: "bg-hat text-[#141414] hover:brightness-95",
        outline: "border border-edge bg-transparent text-ink hover:bg-ink/5",
        ghost: "bg-transparent text-ink-2 hover:text-ink hover:bg-ink/5",
      },
      size: {
        default: "h-11 px-4",
        sm: "h-8 px-3",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

function Button({ className, variant, size, asChild = false, ...props }: React.ComponentProps<"button"> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot : "button";
  return <Comp data-slot="button" className={cn(buttonVariants({ variant, size, className }))} {...props} />;
}

export { Button, buttonVariants };
