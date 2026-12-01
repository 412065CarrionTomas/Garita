import * as React from 'react';
import { cn } from 'cn';
import { ChevronDownIcon } from 'lucide-react';

type NativeSelectProps = Omit<React.ComponentProps<'select'>, 'size'> & {
  size?: 'sm' | 'default';
};

/** Con la lista propia (`base-select`) se puede abrir con una letra sin elegir nada. */
const hasOwnPicker = () =>
  typeof CSS !== 'undefined' &&
  typeof CSS.supports === 'function' &&
  CSS.supports('appearance', 'base-select') &&
  CSS.supports('selector(:open)');

/**
 * Cerrado, el navegador elige la opción que empieza con la letra tipeada. Acá esa letra abre la
 * lista y la resalta: elegir es siempre un clic o Enter.
 */
function openOnType(event: React.KeyboardEvent<HTMLSelectElement>) {
  const select = event.currentTarget;
  if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
  if (event.key.length !== 1 || event.key === ' ') return;
  if (!hasOwnPicker() || select.matches(':open')) return;
  event.preventDefault();
  select.showPicker();
  const letter = event.key.toLocaleLowerCase('es');
  [...select.options]
    .find((option) => !option.disabled && option.text.toLocaleLowerCase('es').startsWith(letter))
    ?.focus();
}

function NativeSelect({ className, size = 'default', onKeyDown, ...props }: NativeSelectProps) {
  return (
    <div
      className={cn(
        'group/native-select relative w-fit has-[select:disabled]:opacity-50',
        className,
      )}
      data-slot="native-select-wrapper"
      data-size={size}
    >
      <select
        data-slot="native-select"
        data-size={size}
        className="h-10 w-full min-w-0 rounded-md border-[1.5px] border-input bg-card py-1 pr-8 pl-3 text-sm text-foreground transition-colors outline-none select-none selection:bg-primary selection:text-primary-foreground placeholder:text-muted-foreground hover:bg-muted disabled:pointer-events-none disabled:cursor-not-allowed aria-invalid:border-danger data-[size=sm]:h-8 data-[size=sm]:py-0.5"
        onKeyDown={(event) => {
          onKeyDown?.(event);
          openOnType(event);
        }}
        {...props}
      />
      <ChevronDownIcon
        className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted-foreground select-none"
        aria-hidden="true"
        data-slot="native-select-icon"
      />
    </div>
  );
}

function NativeSelectOption({ className, ...props }: React.ComponentProps<'option'>) {
  return <option data-slot="native-select-option" className={className} {...props} />;
}

function NativeSelectOptGroup({ className, ...props }: React.ComponentProps<'optgroup'>) {
  return <optgroup data-slot="native-select-optgroup" className={className} {...props} />;
}

export { NativeSelect, NativeSelectOptGroup, NativeSelectOption };
