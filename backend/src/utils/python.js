import path from 'path'
import { fileURLToPath } from 'url'
import fs from 'fs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

/**
 * Resuelve el intérprete de Python que ejecuta los scripts de `src_py/`.
 *
 * Orden de búsqueda:
 *   1. `PYTHON_BIN` (variable de entorno): control explícito del operador.
 *   2. `venv` / `.venv` dentro de la raíz del proyecto.
 *   3. `venv` / `.venv` dentro del directorio PADRE. Este es el caso del VPS:
 *      Taller 2 vive en `/var/www/g2-diegoleo/taller2` y comparte el entorno
 *      virtual de Taller 1, que está en `/var/www/g2-diegoleo/venv`.
 *   4. `python` / `python3` del sistema.
 *
 * Cuando encuentra un entorno virtual devuelve una ruta ABSOLUTA, para no
 * depender del `cwd` del proceso que lo invoca.
 *
 * Antes, un Taller 2 desplegado en subcarpeta no encontraba el venv, caía en
 * silencio al `python3` del sistema y el fallback CLI moría con
 * `ModuleNotFoundError: No module named 'numpy'`.
 */
export function getPythonBin() {
  const isWin = process.platform === 'win32'
  const rootPath = path.resolve(__dirname, '../../../')

  // 1) Variable de entorno: prioridad absoluta y comportamiento predecible.
  if (process.env.PYTHON_BIN) {
    return process.env.PYTHON_BIN
  }

  const pythonRel = isWin ? ['Scripts', 'python.exe'] : ['bin', 'python']

  // 2 y 3) Raíz del proyecto y su padre (venv compartido entre Taller 1 y 2).
  for (const base of [rootPath, path.dirname(rootPath)]) {
    for (const venvName of ['venv', '.venv']) {
      const candidate = path.join(base, venvName, ...pythonRel)
      if (fs.existsSync(candidate)) {
        return candidate
      }
    }
  }

  // 4) Último recurso: el intérprete del sistema.
  return isWin ? 'python' : 'python3'
}
