import { describe, expect, it, vi } from 'vitest';
import { detectSoftwareWebGL, isSoftwareWebGLRenderer } from './render-quality';

describe('software WebGL detection', () => {
  it('identifies software rasterizers and ignores hardware GPUs', () => {
    expect(
      isSoftwareWebGLRenderer('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)))'),
    ).toBe(true);
    expect(isSoftwareWebGLRenderer('llvmpipe (LLVM 15.0.7, 256 bits)')).toBe(true);
    expect(isSoftwareWebGLRenderer('Microsoft Basic Render Driver')).toBe(true);
    expect(isSoftwareWebGLRenderer('ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 Direct3D11)')).toBe(
      false,
    );
    expect(isSoftwareWebGLRenderer('Apple M3')).toBe(false);
    expect(isSoftwareWebGLRenderer(null)).toBe(false);
  });

  it('reads UNMASKED_RENDERER_WEBGL and falls back safely on errors', () => {
    const swiftGl = {
      RENDERER: 0x1f01,
      getExtension: vi.fn(() => ({ UNMASKED_RENDERER_WEBGL: 0x9246 })),
      getParameter: vi.fn((param: number) =>
        param === 0x9246 ? 'Google SwiftShader' : 'WebKit WebGL',
      ),
    } as unknown as WebGLRenderingContext;
    expect(detectSoftwareWebGL(swiftGl)).toBe(true);

    const brokenGl = {
      getExtension: vi.fn(() => {
        throw new Error('context lost');
      }),
    } as unknown as WebGLRenderingContext;
    expect(detectSoftwareWebGL(brokenGl)).toBe(false);
    expect(detectSoftwareWebGL(null)).toBe(false);
  });
});
