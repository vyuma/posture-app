import clone from '@ungap/structured-clone';
import { v4 } from 'uuid';

// Monterey 12.0 ships an earlier WebKit than Safari 15.4. Keep native
// implementations where available, including on updated Monterey systems.
export function installDesktopCompatibility(runtime: Pick<Window, 'structuredClone' | 'crypto'>) {
  runtime.structuredClone ??= value => clone(value);
  // Passing options forces uuid to use getRandomValues, avoiding recursion.
  runtime.crypto.randomUUID ??= () => v4({}) as ReturnType<Crypto['randomUUID']>;
}
