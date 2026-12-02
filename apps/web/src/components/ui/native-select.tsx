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
 * lista y la resalta: elegir es siempre un clic o Enter. Sin `base-select` se abre la lista del
 * sistema, que con letras solo resalta; como no hay `:open`, se recuerda que se abrió hasta que se
 * elige o se sale.
 */
function openOnType(event: React.KeyboardEvent<HTMLSelectElement>) {
  const select = event.currentTarget;
  if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
  if (event.key.length !== 1 || event.key === ' ') return;
  const own = hasOwnPicker();
  if (own ? select.matches(':open') : select.dataset.pickerOpen) return;
  if (typeof select.showPicker !== 'function') return;
  event.preventDefault();
  try {
    select.showPicker();
  } catch {
    // Sin activación del usuario o en un iframe sin permiso: la letra no elige igual.
    return;
  }
  if (!own) {
    select.dataset.pickerOpen = 'true';
    return;
  }
  const letter = event.key.toLocaleLowerCase('es');
  [...select.options]
    .find((option) => !option.disabled && option.text.toLocaleLowerCase('es').startsWith(letter))
    ?.focus();
}
const forgetPicker = (event: React.SyntheticEvent<HTMLSelectElement>) => {
  delete event.currentTarget.dataset.pickerOpen;
};

function NativeSelect({
  className,
  size = 'default',
  onKeyDown,
  onChange,
  onBlur,
  ...props
}: NativeSelectProps) {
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
        onChange={(event) => {
          forgetPicker(event);
          onChange?.(event);
        }}
        onBlur={(event) => {
          forgetPicker(event);
          onBlur?.(event);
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
