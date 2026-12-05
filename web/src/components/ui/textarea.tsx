import { forwardRef, useId, useState, type ChangeEvent, type TextareaHTMLAttributes } from 'react';
import styles from './textarea.module.css';

/**
 * 多行文本输入（纸白实底 + 暖灰细边 + 青绿焦点环 + 等宽字数计数）。
 *
 * 错误态不靠调用方传 className 拼：`error` 同时负责**视觉**（朱砂边框）与**语义**
 * （`aria-invalid` + `aria-describedby` 指向错误文本）。
 */
export type TextareaProps = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'rows'> & {
  /** 错误提示。给了就进错误态，并把提示挂到 `aria-describedby` 上。 */
  error?: string;
  /** 行数，默认 4。 */
  rows?: number;
  /** 是否显示等宽字数计数；传入 `maxLength` 时默认开启。 */
  showCount?: boolean;
};

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  {
    error,
    rows = 4,
    showCount,
    className = '',
    value,
    defaultValue,
    maxLength,
    onChange,
    'aria-describedby': ariaDescribedBy,
    ...rest
  },
  ref,
) {
  const errorId = useId();
  const isControlled = value !== undefined;
  const [uncontrolledLen, setUncontrolledLen] = useState(() =>
    typeof defaultValue === 'string'
      ? defaultValue.length
      : typeof defaultValue === 'number'
        ? String(defaultValue).length
        : 0,
  );

  const currentLength = isControlled ? String(value).length : uncontrolledLen;
  const shouldShowCount = showCount ?? maxLength !== undefined;
  const limitReached = maxLength !== undefined && currentLength >= maxLength;

  const handleChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    if (!isControlled) setUncontrolledLen(event.target.value.length);
    onChange?.(event);
  };

  const describedBy =
    [ariaDescribedBy, error ? errorId : undefined].filter(Boolean).join(' ') || undefined;

  return (
    <span className={styles.root}>
      <textarea
        {...rest}
        ref={ref}
        rows={rows}
        value={value}
        defaultValue={defaultValue}
        maxLength={maxLength}
        onChange={handleChange}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        data-invalid={error ? 'true' : undefined}
        className={[styles.textarea, className].filter(Boolean).join(' ')}
      />
      {error || shouldShowCount ? (
        <span className={styles.footer}>
          {error ? (
            <span id={errorId} role="alert" className={styles.error}>
              {error}
            </span>
          ) : null}
          {shouldShowCount ? (
            <span
              aria-hidden="true"
              className={[styles.count, limitReached ? styles.countReached : undefined]
                .filter(Boolean)
                .join(' ')}
              data-count={
                maxLength !== undefined ? `${currentLength} / ${maxLength}` : String(currentLength)
              }
              data-testid="textarea-count"
            />
          ) : null}
        </span>
      ) : null}
    </span>
  );
});
