import { useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { LEGACY_LEAD_SOURCES } from "@shared/lead-sources";
import { cn } from "@/lib/utils";

type Props = {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  /** Show a first row that clears the filter (maps to empty value). */
  includeAll?: boolean;
  allLabel?: string;
  /** Higher z-index when inside dialogs */
  popoverClassName?: string;
};

export function LeadSourceSelect({
  value,
  onChange,
  placeholder = "Choose...",
  className,
  disabled,
  includeAll = false,
  allLabel = "All",
  popoverClassName,
}: Props) {
  const [open, setOpen] = useState(false);
  const label = value || "";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          disabled={disabled}
          className={cn("h-11 w-full justify-between font-normal text-sm", className)}
        >
          <span className={cn("truncate text-left", !label && "text-muted-foreground")}>{label || placeholder}</span>
          <ChevronDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className={cn("w-[--radix-popover-trigger-width] min-w-[16rem] p-0 z-[200]", popoverClassName)}
        align="start"
        side="bottom"
      >
        <Command>
          <CommandInput placeholder="Search source..." />
          <CommandList className="max-h-72">
            <CommandEmpty>No source found.</CommandEmpty>
            <CommandGroup>
              {includeAll && (
                <CommandItem
                  value="__all__"
                  onSelect={() => {
                    onChange("");
                    setOpen(false);
                  }}
                >
                  <Check className={cn("mr-2 h-4 w-4", !value ? "opacity-100" : "opacity-0")} />
                  {allLabel}
                </CommandItem>
              )}
              {LEGACY_LEAD_SOURCES.map((source) => (
                <CommandItem
                  key={source}
                  value={source}
                  onSelect={() => {
                    onChange(source);
                    setOpen(false);
                  }}
                >
                  <Check className={cn("mr-2 h-4 w-4", value === source ? "opacity-100" : "opacity-0")} />
                  {source}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}