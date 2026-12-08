import json,os,sqlite3,time
path=os.path.expanduser("~/Library/Application Support/LocalWorkbench/data/scheduler.db")
task="analysis_1796736023678"
con=sqlite3.connect(path)
row=con.execute("select chat_json from package_error_analyses where id=?",(task,)).fetchone()
chat=json.loads(row[0] or "[]")
chat.append({"role":"assistant","text":"这次追问已手动结束，Codex 进程已停止，没有返回检查结果。","time":time.strftime("%H:%M:%S")})
con.execute("update package_error_analyses set chat_running=0, chat_json=?, updated_at=? where id=?",(json.dumps(chat,ensure_ascii=False),time.strftime("%Y-%m-%d %H:%M:%S"),task))
con.commit()
print(con.execute("select chat_running, updated_at from package_error_analyses where id=?",(task,)).fetchone())
