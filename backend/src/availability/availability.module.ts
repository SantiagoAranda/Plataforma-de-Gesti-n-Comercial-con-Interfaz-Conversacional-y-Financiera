import { Module } from '@nestjs/common';
import { AvailabilityService } from './availability.service';
import { ScheduleSettingsController } from './schedule-settings.controller';
import { ScheduleSettingsService } from './schedule-settings.service';

@Module({
  controllers: [ScheduleSettingsController],
  providers: [AvailabilityService, ScheduleSettingsService],
  exports: [AvailabilityService],
})
export class AvailabilityModule {}
