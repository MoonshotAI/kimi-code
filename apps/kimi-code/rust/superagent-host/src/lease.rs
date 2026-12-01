use std::collections::HashMap;
use std::time::{Duration, Instant};

pub struct LeaseTable {
    ttl: Duration,
    next: u64,
    leases: HashMap<String, Instant>,
}

impl LeaseTable {
    pub fn new(ttl: Duration) -> Self {
        Self {
            ttl,
            next: 0,
            leases: HashMap::new(),
        }
    }

    pub fn ttl(&self) -> Duration {
        self.ttl
    }

    pub fn acquire(&mut self, now: Instant) -> String {
        self.next += 1;
        let id = format!("lease-{}", self.next);
        self.leases.insert(id.clone(), now + self.ttl);
        id
    }

    pub fn renew(&mut self, id: &str, now: Instant) -> bool {
        match self.leases.get_mut(id) {
            Some(expires) => {
                *expires = now + self.ttl;
                true
            }
            None => false,
        }
    }

    pub fn release(&mut self, id: &str) -> bool {
        self.leases.remove(id).is_some()
    }

    pub fn expire(&mut self, now: Instant) {
        self.leases.retain(|_, expires| *expires > now);
    }

    pub fn live(&self) -> usize {
        self.leases.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_live_leases() {
        let mut table = LeaseTable::new(Duration::from_millis(100));
        let now = Instant::now();
        let a = table.acquire(now);
        let b = table.acquire(now);
        assert_eq!(table.live(), 2);
        assert!(table.release(&a));
        assert_eq!(table.live(), 1);
        assert!(!table.release(&a));
        assert!(table.renew(&b, now));
        assert!(!table.renew(&a, now));
    }

    #[test]
    fn drops_expired_leases() {
        let mut table = LeaseTable::new(Duration::from_millis(100));
        let now = Instant::now();
        let id = table.acquire(now);
        table.expire(now + Duration::from_millis(50));
        assert_eq!(table.live(), 1);
        table.expire(now + Duration::from_millis(101));
        assert_eq!(table.live(), 0);
        assert!(!table.renew(&id, now));
    }
}
