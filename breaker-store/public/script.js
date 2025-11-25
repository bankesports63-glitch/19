// script.js
const API = '';
let STRIPE_KEY = null;

// Fetch publishable key from server so frontend can init Stripe.js
fetch('/config.json').then(r => r.json()).then(cfg => { STRIPE_KEY = cfg.STRIPE_PUBLISHABLE_KEY; if (STRIPE_KEY) window.stripe = Stripe(STRIPE_KEY); }).catch(()=>{});

const el = id => document.getElementById(id);
let cart = JSON.parse(localStorage.getItem('cart_v1') || '[]');
renderCartCount();

async function loadProducts(){
  const brand = el('brandFilter') ? el('brandFilter').value : '';
  const url = brand && brand !== 'all' ? `/api/products?brand=${encodeURIComponent(brand)}` : '/api/products';
  const res = await fetch(url);
  const data = await res.json();
  const grid = el('productsGrid');
  grid.innerHTML = '';
  data.products.forEach(p => {
    const card = document.createElement('div');
    card.className = 'card';
    card.innerHTML = `
      <div class="name">${p.name}</div>
      <div class="price">฿${p.price}</div>
      <div style="margin-top:8px;">
        <button class="button" data-sku="${p.sku}" data-price="${p.price}">เพิ่มลงตะกร้า</button>
      </div>
    `;
    grid.appendChild(card);
  });
  grid.querySelectorAll('.button').forEach(btn => btn.addEventListener('click', e => {
    const sku = e.target.dataset.sku;
    const price = parseInt(e.target.dataset.price);
    addToCart({ sku, name: e.target.closest('.card').querySelector('.name').innerText, price, quantity:1 });
  }));
}

async function fetchBrands(){
  try {
    const res = await fetch('/api/brands');
    const data = await res.json();
    const sel = el('brandFilter');
    if (!sel) return;
    sel.innerHTML = '<option value="all">ทั้งหมด</option>' + data.brands.map(b => `<option value="${b}">${b}</option>`).join('');
    sel.addEventListener('change', () => loadProducts());
  } catch (e) { console.warn('Could not load brands', e); }
}

function addToCart(item){
  const idx = cart.findIndex(c => c.sku === item.sku);
  if (idx >= 0) {
    cart[idx].quantity += 1;
  } else cart.push(item);
  localStorage.setItem('cart_v1', JSON.stringify(cart));
  renderCartCount();
  alert('เพิ่มลงตะกร้าแล้ว');
}

function renderCartCount(){
  el('cartCount').innerText = cart.reduce((s,i)=>s+i.quantity,0);
}

function openModal(id){ document.getElementById(id).setAttribute('aria-hidden','false'); }
function closeModal(id){ document.getElementById(id).setAttribute('aria-hidden','true'); }

document.getElementById('loginOpenBtn').addEventListener('click', ()=>openModal('authModal'));
document.getElementById('closeAuth').addEventListener('click', ()=>closeModal('authModal'));

// bank modal close
document.getElementById('closeBank').addEventListener('click', ()=>closeModal('bankModal'));

document.getElementById('cartOpenBtn').addEventListener('click', ()=>{
  renderCartModal();
  openModal('cartModal');
});
document.getElementById('closeCart').addEventListener('click', ()=>closeModal('cartModal'));

document.getElementById('authForm').addEventListener('submit', async (ev)=>{
  ev.preventDefault();
  const isRegister = document.getElementById('nameGroup').style.display !== 'none';
  const fullName = document.getElementById('fullName').value;
  const email = document.getElementById('email').value;
  const password = document.getElementById('password').value;
  const url = isRegister ? '/api/register' : '/api/login';
  const res = await fetch(url, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ fullName, email, password })});
  const data = await res.json();
  if (!res.ok) return alert(data.error || 'Auth failed');
  localStorage.setItem('token', data.token);
  closeModal('authModal');
  document.getElementById('userArea').innerHTML = `<div>สวัสดี, ${data.user.fullName || data.user.email} <button id="logoutBtn">ออก</button></div>`;
  document.getElementById('logoutBtn').addEventListener('click', ()=>{ localStorage.removeItem('token'); location.reload(); });
});

document.getElementById('toggleAuth').addEventListener('click', (e)=>{
  e.preventDefault();
  const nameGroup = document.getElementById('nameGroup');
  const title = document.getElementById('authTitle');
  const btn = document.getElementById('authSubmit');
  if (nameGroup.style.display === 'none'){
    nameGroup.style.display = 'block'; title.innerText='สมัครสมาชิก'; btn.innerText='สมัคร';
  } else {
    nameGroup.style.display = 'none'; title.innerText='เข้าสู่ระบบ'; btn.innerText='เข้าสู่ระบบ';
  }
});

function renderCartModal(){
  const container = el('cartItems');
  container.innerHTML = '';
  let total = 0;
  cart.forEach((it, idx) => {
    total += it.price*it.quantity;
    const elRow = document.createElement('div');
    elRow.innerHTML = `${it.name} x ${it.quantity} - ฿${it.price*it.quantity} <button data-idx="${idx}">ลบ</button>`;
    container.appendChild(elRow);
  });
  el('cartTotal').innerText = total;
  container.querySelectorAll('button').forEach(b => b.addEventListener('click', (e)=> {
    const idx = parseInt(e.target.dataset.idx);
    cart.splice(idx,1);
    localStorage.setItem('cart_v1', JSON.stringify(cart));
    renderCartModal(); renderCartCount();
  }));
  el('checkoutStripeBtn').onclick = checkoutStripe;
  el('checkoutBankBtn').onclick = ()=>{ openModal('bankModal'); };
}

async function checkoutStripe(){
  const token = localStorage.getItem('token');
  if (!token) { alert('กรุณาเข้าสู่ระบบก่อนชำระเงิน'); openModal('authModal'); return; }
  if (cart.length === 0) return alert('ตะกร้าว่าง');
  // prepare items
  const items = cart.map(i => ({ sku: i.sku, quantity: i.quantity }));
  const res = await fetch('/api/create-checkout-session', {
    method: 'POST',
    headers: { 'Content-Type':'application/json', 'Authorization':'Bearer '+token },
    body: JSON.stringify({ items })
  });
  const data = await res.json();
  if (!res.ok) return alert(data.error || 'Checkout failed');
  // redirect to stripe-hosted checkout
  window.location = data.url;
}

// Bank transfer form
document.getElementById('bankForm').addEventListener('submit', async (ev)=>{
  ev.preventDefault();
  const token = localStorage.getItem('token');
  if (!token) { alert('กรุณาเข้าสู่ระบบก่อนชำระเงิน'); openModal('authModal'); return; }
  if (cart.length === 0) return alert('ตะกร้าว่าง');
  const fd = new FormData();
  fd.append('items', JSON.stringify(cart));
  fd.append('slip', document.getElementById('slipFile').files[0]);
  const res = await fetch('/api/order-bank', {
    method: 'POST',
    headers: { 'Authorization':'Bearer '+token },
    body: fd
  });
  const data = await res.json();
  if (!res.ok) return alert(data.error || 'Order failed');
  alert('สร้างคำสั่งซื้อสำเร็จ รอการตรวจสอบสลิป');
  localStorage.removeItem('cart_v1'); cart = [];
  closeModal('bankModal'); closeModal('cartModal'); renderCartCount();
});

loadProducts();
renderCartCount();

// init: check token and populate user area; load brands
async function init(){
  const token = localStorage.getItem('token');
  if (token){
    try {
      const res = await fetch('/api/me', { headers: { 'Authorization': 'Bearer '+token } });
      if (res.ok){
        const data = await res.json();
        document.getElementById('userArea').innerHTML = `<div>สวัสดี, ${data.user.fullName || data.user.email} <button id="logoutBtn">ออก</button></div>`;
        document.getElementById('logoutBtn').addEventListener('click', ()=>{ localStorage.removeItem('token'); location.reload(); });
      }
    } catch (e) { console.warn('Auth check failed', e); }
  }
  // try load brands (if select exists)
  await fetchBrands();
}

init();
