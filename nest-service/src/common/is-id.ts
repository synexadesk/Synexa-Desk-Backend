import { Matches, ValidationOptions } from 'class-validator';
import { UUID_PATTERN } from './values';

/**
 * Checks that a value is an id (uuid), e.g.  @IsId() inbox_id  or  @IsId({ each: true }) label_ids
 *
 * We don't use class-validator's @IsUUID(): it also checks the uuid "version" digit and so refuses
 * ids that Postgres accepts, like the demo ids 11111111-1111-1111-1111-111111111111.
 */
export const IsId = (options?: ValidationOptions) =>
  Matches(UUID_PATTERN, { message: options?.each ? 'each value in $property must be an id' : '$property must be an id', ...options });
