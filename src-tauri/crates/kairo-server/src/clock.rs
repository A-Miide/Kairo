//! Local wall-clock times (stage timers end at a time of day).

use chrono::{DateTime, Days, Local, NaiveDate, TimeZone};

/// How far past midnight an end time may reach (src/service_plan.js nextAt says the same). Further off than this, a time
/// that has gone by today is taken as gone by, not as a countdown through the night.
const OVERNIGHT_MS: u64 = 6 * 60 * 60 * 1000;

fn on(day: NaiveDate, h: u32, m: u32) -> Option<u64> {
    let t = Local.from_local_datetime(&day.and_hms_opt(h, m, 0)?).earliest()?;
    u64::try_from(t.timestamp_millis()).ok()
}

/// The next `h:m` local time after `now_ms` (epoch milliseconds): today's, or tomorrow's when today's has gone by and
/// tomorrow's is close ("12:00 AM" set at 11:50 PM). Otherwise today's, which has passed.
pub fn next_at(h: u32, m: u32, now_ms: u64) -> Option<u64> {
    let now: DateTime<Local> = Local.timestamp_millis_opt(i64::try_from(now_ms).ok()?).single()?;
    let today = on(now.date_naive(), h, m)?;
    if today > now_ms {
        return Some(today);
    }
    let tomorrow = on(now.date_naive().checked_add_days(Days::new(1))?, h, m)?;
    Some(if tomorrow - now_ms <= OVERNIGHT_MS { tomorrow } else { today })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(day: u32, h: u32, m: u32) -> u64 {
        on(NaiveDate::from_ymd_opt(2026, 12, day).unwrap(), h, m).unwrap()
    }

    #[test]
    fn an_end_time_past_midnight_is_tomorrows() {
        let new_year = on(NaiveDate::from_ymd_opt(2027, 1, 1).unwrap(), 0, 0).unwrap();
        assert_eq!(next_at(0, 0, at(31, 23, 50)), Some(new_year));
        assert_eq!(next_at(0, 30, at(30, 22, 0)), Some(at(31, 0, 30)));
    }

    #[test]
    fn an_end_time_later_today_is_todays() {
        assert_eq!(next_at(11, 45, at(30, 11, 0)), Some(at(30, 11, 45)));
        assert_eq!(next_at(23, 59, at(30, 0, 5)), Some(at(30, 23, 59)));
    }

    #[test]
    fn a_time_that_has_just_gone_by_is_not_a_day_long_countdown() {
        assert_eq!(next_at(11, 45, at(30, 11, 45)), Some(at(30, 11, 45)));
        assert_eq!(next_at(23, 40, at(30, 23, 50)), Some(at(30, 23, 40)));
        assert_eq!(next_at(0, 0, at(30, 17, 59)), Some(at(30, 0, 0)));
    }
}
