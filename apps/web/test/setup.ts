import '@testing-library/jest-dom/vitest';

class TestResizeObserver {
  disconnect() {}
  observe() {}
  unobserve() {}
}

globalThis.ResizeObserver = TestResizeObserver as typeof ResizeObserver;
