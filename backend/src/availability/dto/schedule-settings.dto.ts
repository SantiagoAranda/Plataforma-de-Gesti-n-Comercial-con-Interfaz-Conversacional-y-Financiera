import { HolidayPolicy } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

export class DayWindowInput {
  @IsInt()
  startMinute!: number;

  @IsInt()
  endMinute!: number;
}

/** Business policy. `windows` is required (non-empty) only for SPECIAL and ignored otherwise. */
export class HolidaySettingsDto {
  @IsEnum(HolidayPolicy)
  policy!: HolidayPolicy;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(48)
  @ValidateNested({ each: true })
  @Type(() => DayWindowInput)
  windows?: DayWindowInput[];
}

/** Service policy. policy null => inherit the business policy. */
export class ItemHolidaySettingsDto {
  @ValidateIf((_, value) => value !== null)
  @IsEnum(HolidayPolicy)
  policy!: HolidayPolicy | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(48)
  @ValidateNested({ each: true })
  @Type(() => DayWindowInput)
  windows?: DayWindowInput[];
}

export class CreateScheduleExceptionDto {
  // Omitted/null => applies to every service of the business.
  @IsOptional()
  @IsUUID()
  itemId?: string | null;

  @Matches(DATE_KEY, { message: 'La fecha debe tener el formato AAAA-MM-DD.' })
  date!: string;

  @IsBoolean()
  closed!: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(48)
  @ValidateNested({ each: true })
  @Type(() => DayWindowInput)
  windows?: DayWindowInput[];

  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string | null;
}

/** The scope (itemId) of an exception cannot change: delete it and create another one. */
export class UpdateScheduleExceptionDto {
  @IsOptional()
  @Matches(DATE_KEY, { message: 'La fecha debe tener el formato AAAA-MM-DD.' })
  date?: string;

  @IsOptional()
  @IsBoolean()
  closed?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(48)
  @ValidateNested({ each: true })
  @Type(() => DayWindowInput)
  windows?: DayWindowInput[];

  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string | null;
}
