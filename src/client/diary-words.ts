export const diaryWords = {
  inAccount: 'It is kept in your account, on our server. We don’t read it, but whoever runs the server technically could.',
  notKeptHere: 'This browser doesn’t let us save the diary here. What hasn’t reached your account is gone when you close the page.',
  notShared: 'The diary wasn’t shared.',
  claim: (count: number) =>
    `Move ${count} ${count === 1 ? 'entry' : 'entries'} from this device into your account?`,
  move: 'Move',
  leave: 'Leave here',
  drop: 'Delete from this device',
  dropSure: 'Delete these entries from this device for good?',
}
