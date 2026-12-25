import { cn as cnPkg } from 'cn';

export function cn(...inputs: Parameters<typeof cnPkg>) {
  return cnPkg(...inputs);
}
