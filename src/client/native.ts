/** True inside the Android app. Everything below does nothing and answers false in a browser. */
export function isApp(): boolean {
  return false
}

/** Plans a reminder 15 minutes before the circle. False if it was refused or it is too late. */
export async function remindBefore(_startsAt: number): Promise<boolean> {
  return false
}

export async function shareText(_name: string, _text: string): Promise<boolean> {
  return false
}

export async function keepAwake(_on: boolean): Promise<void> {}
