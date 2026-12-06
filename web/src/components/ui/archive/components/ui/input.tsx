import { forwardRef, type ComponentRef } from 'react';
import RingInput, {
  Size,
  type InputProps as RingInputProps,
} from '@jetbrains/ring-ui-built/components/input/input';

export type InputProps = RingInputProps & {
  /** 让输入框填满父容器；表单里默认都该是 true。 */
  fullWidth?: boolean;
};

export const Input = forwardRef<ComponentRef<typeof RingInput>, InputProps>(function Input(
  { fullWidth, ...props },
  ref,
) {
  const explicitSize = (props as { size?: Size }).size;
  return (
    <RingInput
      ref={ref}
      {...props}
      {...(fullWidth && explicitSize === undefined ? { size: Size.FULL } : {})}
    />
  );
});
