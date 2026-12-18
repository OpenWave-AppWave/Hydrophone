/** "1" for `speaker_0`: the number an unlabelled speaker is shown with ("Speaker 1"). Browser-safe. */
export const speakerNumber = (speaker: string) => {
  const n = /(\d+)$/.exec(speaker)?.[1];
  return n === undefined ? speaker : String(Number(n) + 1);
};
