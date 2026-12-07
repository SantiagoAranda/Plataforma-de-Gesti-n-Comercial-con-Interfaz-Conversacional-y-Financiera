import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { BusinessActiveGuard } from '../common/guards/business-active.guard';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import {
  CreateScheduleExceptionDto,
  HolidaySettingsDto,
  ItemHolidaySettingsDto,
  UpdateScheduleExceptionDto,
} from './dto/schedule-settings.dto';
import { ScheduleSettingsService } from './schedule-settings.service';

/** F1.7-A management API. The business always comes from the session, never from the request. */
@UseGuards(JwtAuthGuard, BusinessActiveGuard)
@Controller('schedule')
export class ScheduleSettingsController {
  constructor(private readonly settings: ScheduleSettingsService) {}

  @Get('holidays')
  holidays(@Query('year') year?: string) {
    return this.settings.holidays(year);
  }

  @Get('holiday-settings')
  getHolidaySettings(@Req() req: any) {
    return this.settings.getHolidaySettings(req.user.businessId);
  }

  @Put('holiday-settings')
  updateHolidaySettings(@Req() req: any, @Body() dto: HolidaySettingsDto) {
    return this.settings.updateHolidaySettings(req.user.businessId, dto);
  }

  @Get('items/:itemId/holiday-settings')
  getItemHolidaySettings(@Req() req: any, @Param('itemId', ParseUUIDPipe) itemId: string) {
    return this.settings.getItemHolidaySettings(req.user.businessId, itemId);
  }

  @Put('items/:itemId/holiday-settings')
  updateItemHolidaySettings(@Req() req: any, @Param('itemId', ParseUUIDPipe) itemId: string, @Body() dto: ItemHolidaySettingsDto) {
    return this.settings.updateItemHolidaySettings(req.user.businessId, itemId, dto);
  }

  @Get('exceptions')
  listExceptions(@Req() req: any, @Query('from') from?: string, @Query('to') to?: string, @Query('itemId') itemId?: string) {
    return this.settings.listExceptions(req.user.businessId, { from, to, itemId });
  }

  @Post('exceptions')
  createException(@Req() req: any, @Body() dto: CreateScheduleExceptionDto) {
    return this.settings.createException(req.user.businessId, dto);
  }

  @Patch('exceptions/:id')
  updateException(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateScheduleExceptionDto) {
    return this.settings.updateException(req.user.businessId, id, dto);
  }

  @Delete('exceptions/:id')
  deleteException(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.settings.deleteException(req.user.businessId, id);
  }
}
