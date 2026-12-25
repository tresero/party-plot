import { Progress as ProgressPrimitive } from "@base-ui/react/progress"
import { cn } from "cn"

/** A bar; value null shows it as still to start (indeterminate). */
function Progress({ className, ...props }: ProgressPrimitive.Root.Props) {
  return (
    <ProgressPrimitive.Root data-slot="progress" className={cn("w-full", className)} {...props}>
      <ProgressPrimitive.Track data-slot="progress-track" className="relative h-1.5 w-full overflow-hidden rounded-full bg-primary/20">
        <ProgressPrimitive.Indicator data-slot="progress-indicator"
          className="h-full bg-primary transition-all data-indeterminate:w-1/3 data-indeterminate:animate-pulse" />
      </ProgressPrimitive.Track>
    </ProgressPrimitive.Root>
  )
}

export { Progress }
