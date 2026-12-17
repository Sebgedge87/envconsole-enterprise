/**
 * Choosing one of a few things. Short lists show as pills (a row of buttons, the chosen one filled),
 * as the current console does; long or grouped lists become a drop-down in the console's own style
 * (Fluent's Dropdown, with type-to-find). Never the browser's native select.
 */
import { Button, Dropdown, Option, OptionGroup } from "@fluentui/react-components";

/** Lists up to this long show as pills. */
export const MAX_PILLS = 6;

/** One choice in a Choice list. */
export interface ChoiceOption {
  value: string;
  label: string;
  /** A heading the option is listed under. */
  group?: string;
}

/**
 * Pills for a short list, a drop-down for a long or grouped one (or when `list` asks for one, as in a
 * table cell). The value is the chosen option's value.
 */
export function Choice({ value, options, onChange, label, size, className, placeholder, list, ...field }: Readonly<{ value: string; options: ChoiceOption[]; onChange: (value: string) => void; label?: string; size?: "small" | "medium"; className?: string; placeholder?: string; list?: boolean; id?: string; "aria-labelledby"?: string; "aria-describedby"?: string }>) {
  const current = options.find((o) => o.value === value);
  if (!list && options.length <= MAX_PILLS && !options.some((o) => o.group))
    return (
      <div role="radiogroup" className={`pills${className ? (" " + className) : ""}`} aria-label={label} aria-labelledby={label ? undefined : field["aria-labelledby"]} aria-describedby={field["aria-describedby"]} id={field.id}>
        {options.map((o) => (
          <Button key={o.value} role="radio" aria-checked={o.value === value} size={size ?? "medium"} appearance={o.value === value ? "primary" : "secondary"} onClick={() => onChange(o.value)}>
            {o.label}
          </Button>
        ))}
      </div>
    );
  const groups: { name: string | undefined; items: ChoiceOption[] }[] = [];
  for (const o of options) {
    const last = groups.at(-1);
    if (last && last.name === o.group) last.items.push(o);
    else groups.push({ name: o.group, items: [o] });
  }
  const item = (o: ChoiceOption, i: number) => (
    <Option key={`${o.group ?? ""}|${o.value}|${i}`} value={o.value} text={o.label}>
      {o.label}
    </Option>
  );
  return (
    <Dropdown
      {...field}
      className={className}
      size={size ?? "medium"}
      aria-label={label}
      value={current?.label ?? ""}
      placeholder={placeholder}
      selectedOptions={[value]}
      onOptionSelect={(_, d) => d.optionValue !== undefined && onChange(d.optionValue)}
      positioning="below-start"
      inlinePopup
    >
      {groups.map((g, gi) =>
        g.name ? (
          <OptionGroup key={`${g.name}-${gi}`} label={g.name}>
            {g.items.map(item)}
          </OptionGroup>
        ) : (
          g.items.map(item)
        )
      )}
    </Dropdown>
  );
}
