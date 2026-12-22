@echo off
REM 자리에서 실행: 올라갈 청구서 목록(판정된 구매 건, 일반+긴급)을 보여 주고 Enter를 누르면 ERP에 등록하고 종료
cd /d "%~dp0"
python erp_auto_register.py
