// Service worker بسيط: بيخلي الموقع يتثبّت كتطبيق، ومش بيخزّن أي بيانات أو طلبات API.
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',()=>{});
