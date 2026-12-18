import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { Public } from '../../common/decorators';
import { RateDto } from './csat.dto';
import { CsatService } from './csat.service';

// The customer's survey page (no login: the signed link is the key)
@Controller('csat')
export class CsatController {
  constructor(private readonly csat: CsatService) {}

  /** GET /csat/:token */
  @Public()
  @Get(':token')
  survey(@Param('token') token: string) {
    return this.csat.survey(token);
  }

  /** POST /csat/:token  { rating: 1-5, comment? } */
  @Public()
  @Post(':token')
  @HttpCode(200)
  rate(@Param('token') token: string, @Body() dto: RateDto) {
    return this.csat.rate(token, dto);
  }
}
