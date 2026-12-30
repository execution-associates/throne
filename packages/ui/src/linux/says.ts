export const cannot =
  "This browser can't run the shell. It needs a current Chrome or Edge (137), Firefox (153) or Safari (27)."
const safe =
  "It is tried again by itself. Your files are kept in this browser; what was written in the last moment before a page is closed may be missing."
/** Said where a terminal would be, once its Linux has not started. */
export const notStarted = (why: string): string =>
  `The shell didn't start: ${why.replace(/\.$/, "")}. ${safe}`
export const otherTab =
  "The shell is open in another tab of this browser. Close that one to have it here."
/** Whether what a terminal says of itself is over with time, or once the person has done something. */
export const passes = (reason: string): boolean => reason.endsWith(safe) || reason === otherTab
/** Its Linux would go on in memory alone, with an empty home, and lose it with the page. */
export const unopened =
  "The shell's disk in this browser couldn't be opened, and none of your files on it was changed. Loading the page again tries once more. In Throne, New terminal offers to delete it and begin with an empty one."
/** Its Linux didn't start any more with what had been changed in it, as when its /bin/sh is gone. */
export const mended =
  "The shell's Linux in this browser was broken, and is as new again. Your home folder is as it was. What you had installed or changed outside it was put aside in /data/distros."
/** Said to whoever asks for a terminal: an agent tells its person, and the form has the choice beside it. */
export const unreadable =
  "The shell's disk in this browser can't be read, and nothing on it was changed. In Throne, New terminal offers to delete it and begin with an empty one."
