import { forwardRef, type ComponentRef } from 'react';
import RingButton, { type ButtonProps } from '@jetbrains/ring-ui-built/components/button/button';

export type { ButtonProps };

export const Button = forwardRef<ComponentRef<typeof RingButton>, ButtonProps>(
  function Button(props, ref) {
    return <RingButton ref={ref} {...props} />;
  },
);
