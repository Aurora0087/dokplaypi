import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

export interface ChoiceOption {
  value: string
  label: string
}

/** shadcn Select with a flat option list; `name` submits with forms. */
export function Choice({
  id,
  name,
  value,
  defaultValue,
  onValueChange,
  options,
  "aria-label": ariaLabel,
  className,
}: {
  id?: string
  name?: string
  value?: string
  defaultValue?: string
  onValueChange?: (value: string) => void
  options: ChoiceOption[]
  "aria-label"?: string
  className?: string
}) {
  return (
    <Select
      name={name}
      items={options}
      value={value}
      defaultValue={defaultValue}
      onValueChange={(next) => onValueChange?.(String(next ?? ""))}
    >
      <SelectTrigger id={id} aria-label={ariaLabel} className={className}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
