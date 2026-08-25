import { config } from 'dotenv';
import { resolve } from 'node:path';
import { webcrypto } from 'node:crypto';

// Carga .env.test ANTES de que se importe AppModule/ConfigModule, para que
// los e2e corran contra la DB/Redis de test y no contra los datos de dev que
// se verificaron manualmente durante el desarrollo.
config({ path: resolve(__dirname, '../.env.test') });

// El entorno de Jest no expone `globalThis.crypto` como lo hace Node fuera de
// Jest. El runtime de Prisma 7 hace `globalThis.crypto ?? await import("node:crypto")`
// como fallback, y ese `import()` dinámico falla bajo el VM de Jest sin
// --experimental-vm-modules. Definir `globalThis.crypto` aquí hace que el `??`
// nunca llegue a evaluar el import dinámico.
if (!globalThis.crypto) {
  (globalThis as unknown as { crypto: Crypto }).crypto = webcrypto as Crypto;
}
