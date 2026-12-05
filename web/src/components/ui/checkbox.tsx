import {
  forwardRef,
  useEffect,
  useRef,
  type CSSProperties,
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
} from 'react';
import styles from './checkbox.module.css';

export interface CheckboxProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string | null | undefined;
  containerClassName?: string | null | undefined;
  containerStyle?: CSSProperties | undefined;
  cellClassName?: string | null | undefined;
  labelClassName?: string | null | undefined;
  indeterminate?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  help?: ReactNode;
  containerDataTest?: string | null | undefined;
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (typeof ref === 'function') ref(value);
  else if (ref && typeof ref === 'object') {
    (ref as { current: T | null }).current = value;
  }
}

/**
 * 复选框（磨砂档案纸白底 + 墨黑勾选/半选态 + 青绿焦点环）。
 */
export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(function Checkbox(
  {
    label,
    children,
    containerClassName,
    containerStyle,
    cellClassName,
    labelClassName,
    indeterminate = false,
    inputRef,
    help,
    containerDataTest,
    className,
    disabled,
    ...rest
  },
  ref,
) {
  const innerRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (innerRef.current) {
      innerRef.current.indeterminate = Boolean(indeterminate);
    }
  }, [indeterminate]);

  const setRefs = (node: HTMLInputElement | null) => {
    innerRef.current = node;
    if (node) node.indeterminate = Boolean(indeterminate);
    assignRef(ref, node);
    assignRef(inputRef, node);
  };

  const labelContent = label ?? children;

  return (
    <span
      className={[styles.root, containerClassName].filter(Boolean).join(' ')}
      style={containerStyle}
      data-test={containerDataTest ?? undefined}
    >
      <label
        className={[styles.check, cellClassName].filter(Boolean).join(' ')}
        data-disabled={disabled ? 'true' : undefined}
      >
        <input
          {...rest}
          ref={setRefs}
          type="checkbox"
          disabled={disabled}
          className={[styles.input, className].filter(Boolean).join(' ')}
        />
        {labelContent !== undefined && labelContent !== null && labelContent !== '' ? (
          <span className={[styles.label, labelClassName].filter(Boolean).join(' ')}>
            {labelContent}
          </span>
        ) : null}
      </label>
      {help ? <span className={styles.help}>{help}</span> : null}
    </span>
  );
});
