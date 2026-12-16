/** A machine key (`local` or `ssh:<host>`, see machineOf) as the UI names it: "this computer" or the host. */
export const machineName = (machine: string) => (machine === 'local' ? 'this computer' : machine.replace(/^ssh:/, ''));
