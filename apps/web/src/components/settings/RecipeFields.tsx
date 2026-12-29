import { useGT } from "gt-react";
import type { RecipeDraft, RecipeReference } from "@t3tools/contracts/recipe";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

export function RecipeChoice<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: T;
  options: readonly { id: T; label: string }[];
  onChange: (id: T) => void;
  disabled?: boolean;
}) {
  return (
    <div className="grid gap-1.5">
      <Label>{label}</Label>
      <Select
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          if (next !== null) onChange(next);
        }}
      >
        <SelectTrigger size="sm" aria-label={label}>
          <SelectValue>{options.find((o) => o.id === value)?.label ?? value}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {options.map((option) => (
            <SelectItem key={option.id} value={option.id} label={option.label}>
              {option.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

export function RecipeInputs({
  recipe,
  values,
  onChange,
}: {
  recipe: RecipeDraft;
  values: RecipeReference["values"];
  onChange: (values: RecipeReference["values"]) => void;
}) {
  const gt = useGT();
  return recipe.variables.map((v) => (
    <label key={v.name} className="grid gap-1.5 text-sm">
      {v.label || v.name}
      <Input
        value={Object.hasOwn(values, v.name) ? (values[v.name] ?? "") : ""}
        placeholder={v.defaultValue?.trim() ? v.defaultValue : gt`Required`}
        required={!v.defaultValue?.trim()}
        onChange={(event) => onChange({ ...values, [v.name]: event.target.value })}
      />
      {v.description && <span className="text-xs text-muted-foreground">{v.description}</span>}
    </label>
  ));
}
