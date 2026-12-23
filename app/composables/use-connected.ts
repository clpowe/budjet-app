export function useConnected(initializer?: () => boolean) {
  return useState<boolean>("connected", initializer);
}
