import { ToastrService } from 'ngx-toastr';

export const MAX_UPLOAD_SIZE_MB = 1;
export const MAX_UPLOAD_SIZE_BYTES = MAX_UPLOAD_SIZE_MB * 1024 * 1024;

/**
 * Validates the size of the file(s) picked in a file input change event.
 * If any file exceeds the limit, shows an error toast, clears the input and returns false.
 */
export function isUploadWithinSizeLimit(
  event: any,
  toastr: ToastrService,
  label: string = 'File',
  maxBytes: number = MAX_UPLOAD_SIZE_BYTES
): boolean {
  const input = event?.target as HTMLInputElement | null;
  const files: File[] = input?.files ? Array.from(input.files) : [];
  const tooLarge = files.find(f => f.size > maxBytes);
  if (!tooLarge) {
    return true;
  }
  const maxMb = maxBytes / (1024 * 1024);
  const sizeMb = (tooLarge.size / (1024 * 1024)).toFixed(2);
  toastr.error(
    `"${tooLarge.name}" is ${sizeMb} MB. ${label} must not exceed ${maxMb} MB.`,
    'File Too Large'
  );
  if (input) {
    input.value = '';
  }
  return false;
}
