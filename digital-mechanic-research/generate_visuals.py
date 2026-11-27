from pathlib import Path
import matplotlib.pyplot as plt
from matplotlib.patches import FancyBboxPatch, FancyArrowPatch

out=Path('/Users/yaroslavlikh/Desktop/iikuznica/digital-mechanic-research/assets');out.mkdir(exist_ok=True)
plt.rcParams['font.family']='DejaVu Sans'
fig,ax=plt.subplots(figsize=(14,7),dpi=170);fig.patch.set_facecolor('#101612');ax.set_facecolor('#101612');ax.set_xlim(0,14);ax.set_ylim(0,7);ax.axis('off')
boxes=[(.3,4.4,2.1,1.15,'Выбор ТС\nи сессии'),(2.9,4.4,2.4,1.15,'Mock ML API\nвердикт и качество'),(5.8,5.35,2.4,1.0,'Норма\nконтроль'),(5.8,4.0,2.4,1.0,'Сбой\nновая запись'),(5.8,2.65,2.4,1.0,'Отклонение\nне диагноз'),(8.9,4.4,2.2,1.15,'RAG по модели\nдвигателя'),(11.6,4.4,2.1,1.15,'Процедуры\nи PDF-страницы'),(11.6,1.8,2.1,1.15,'Mock ТОиР\nticket_id'),(8.9,1.8,2.2,1.15,'Черновик и\nподтверждение'),(2.9,1.2,2.4,1.15,'История ТС\nи динамика')]
for x,y,w,h,text in boxes:
 p=FancyBboxPatch((x,y),w,h,boxstyle='round,pad=.03,rounding_size=.1',facecolor='#1d2a20',edgecolor='#c4f465',linewidth=1.3);ax.add_patch(p);ax.text(x+w/2,y+h/2,text,ha='center',va='center',fontsize=10,color='#eef4ef',fontweight='600')
for a,b in [((2.4,4.98),(2.9,4.98)),((5.3,4.98),(5.8,5.85)),((5.3,4.98),(5.8,4.5)),((5.3,4.98),(5.8,3.15)),((8.2,3.15),(9.8,4.4)),((11.1,4.98),(11.6,4.98)),((12.65,4.4),(10,2.95)),((11.1,2.38),(11.6,2.38)),((5.3,4.6),(4.1,2.35))]:ax.add_patch(FancyArrowPatch(a,b,arrowstyle='-|>',mutation_scale=14,color='#c4f465',linewidth=1.4))
ax.text(.3,6.5,'Цифровой механик: целевой контур решения',fontsize=20,color='#eef4ef',fontweight='700');ax.text(.3,6.1,'ML ставит сигнал, документация направляет проверку, человек подтверждает действие',fontsize=11,color='#a6b2aa')
fig.savefig(out/'target-architecture.png',bbox_inches='tight',facecolor=fig.get_facecolor());plt.close(fig)

labels=['Норма','Отклонение','Сбой записи'];values=[111,69,15];colors=['#4fbe83','#f1bd61','#ef8277']
fig,ax=plt.subplots(figsize=(10,5),dpi=170);fig.patch.set_facecolor('#f5f7f4');ax.set_facecolor('#f5f7f4');bars=ax.barh(labels,values,color=colors,height=.52);ax.invert_yaxis();ax.set_xlabel('Количество проверок');ax.set_title('195 синтетических проверок в материалах заказчика',loc='left',fontsize=15,fontweight='700');ax.spines[['top','right','left']].set_visible(False);ax.grid(axis='x',alpha=.15);ax.set_axisbelow(True)
for bar,val in zip(bars,values):ax.text(val+2,bar.get_y()+bar.get_height()/2,str(val),va='center',fontweight='700')
fig.tight_layout();fig.savefig(out/'mock-sessions.png',bbox_inches='tight',facecolor=fig.get_facecolor());print(out)
