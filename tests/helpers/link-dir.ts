import { symlink } from 'fs/promises'

/**
 * Link de pasta para os testes. No Windows sem Modo Desenvolvedor, symlink dá
 * EPERM; a junction não exige privilégio e também é um link para o `lstat`.
 */
export async function linkDir(target: string, path: string): Promise<void> {
  try {
    await symlink(target, path, 'dir')
  } catch (err) {
    if (process.platform !== 'win32' || (err as NodeJS.ErrnoException).code !== 'EPERM') throw err
    await symlink(target, path, 'junction')
  }
}
