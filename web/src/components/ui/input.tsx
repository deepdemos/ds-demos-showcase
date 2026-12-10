import { forwardRef, useId, type InputHTMLAttributes, type ReactNode, type Ref } from 'react';
import styles from './input.module.css';

export type InputSize = 'AUTO' | 'S' | 'M' | 'L' | 'FULL';

export type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> & {
  /** 让输入框填满父容器；表单里默认占满父容器。 */
  fullWidth?: boolean;
  /** 显式宽度档位（兼容既有调用）或原生字符宽度数字。 */
  size?: InputSize | number;
  /** 可选字段标签；传入后会渲染与输入框关联的 `<label>`。 */
  label?: ReactNode;
  /** 校验错误提示；非空时进入错误态并挂到 `aria-describedby`。 */
  error?: ReactNode | null;
  /** 辅助说明文字。 */
  help?: ReactNode | null;
  /** 透传给原生 `<input>` 的额外类名。 */
  inputClassName?: string | null;
  /** 兼容旧版 ref 属性名。 */
  inputRef?: Ref<HTMLInputElement>;
  /** 无边框模式。 */
  borderless?: boolean | null;
};

function mergeRefs<T>(...refs: (Ref<T> | undefined)[]): (node: T | null) => void {
  return (node) => {
    for (const ref of refs) {
      if (typeof ref === 'function') ref(node);
      else if (ref && typeof ref === 'object') {
        (ref as { current: T | null }).current = node;
      }
    }
  };
}

function resolveWidthClass(size: InputSize | number | undefined, fullWidth: boolean): string {
  if (typeof size === 'string') {
    switch (size) {
      case 'S':
        return styles.sizeS;
      case 'M':
        return styles.sizeM;
      case 'L':
        return styles.sizeL;
      case 'AUTO':
        return styles.sizeAuto;
      case 'FULL':
        return styles.fullWidth;
    }
  }
  return fullWidth ? styles.fullWidth : styles.sizeM;
}

/**
 * 单行文本输入框（纸白实底 + 暖灰细边 + 青绿焦点环）。
 */
export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  {
    fullWidth = true,
    size,
    label,
    error,
    help,
    className,
    inputClassName,
    inputRef,
    borderless,
    id,
    'aria-describedby': ariaDescribedBy,
    'aria-invalid': ariaInvalid,
    ...rest
  },
  ref,
) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const errorId = useId();
  const helpId = useId();

  const hasError = Boolean(error);
  const hasHelp = help !== undefined && help !== null && help !== '';
  const widthSize = typeof size === 'string' ? size : fullWidth ? 'FULL' : 'M';
  const widthClass = resolveWidthClass(size, fullWidth);

  const describedBy =
    [ariaDescribedBy, hasError ? errorId : undefined, hasHelp ? helpId : undefined]
      .filter(Boolean)
      .join(' ') || undefined;

  return (
    <span
      className={[styles.root, widthClass, className].filter(Boolean).join(' ')}
      data-size={widthSize}
    >
      {label !== undefined && label !== null && label !== '' ? (
        <label htmlFor={inputId} className={styles.label}>
          {label}
        </label>
      ) : null}
      <input
        {...rest}
        ref={mergeRefs(ref, inputRef)}
        id={inputId}
        size={typeof size === 'number' ? size : undefined}
        aria-invalid={hasError ? true : ariaInvalid}
        aria-describedby={describedBy}
        className={[styles.input, borderless ? styles.borderless : undefined, inputClassName]
          .filter(Boolean)
          .join(' ')}
      />
      {hasHelp ? (
        <span id={helpId} className={styles.help}>
          {help}
        </span>
      ) : null}
      {hasError ? (
        <span id={errorId} role="alert" className={styles.error}>
          {error}
        </span>
      ) : null}
    </span>
  );
});
